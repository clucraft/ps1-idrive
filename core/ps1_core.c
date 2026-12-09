/* ps1_core.c - the PlayStation emulator as a program of its own.
 *
 * PCSX-ReARMed is built as a libretro core and linked into this file, which is everything around it: it loads one game,
 * runs it at the console's own speed, and talks to the app in packets over the connection it was started with
 * (standard input and output - the game loader hands over the app's own connection, so the pictures do not pass
 * through the loader).
 *
 *   ps1-core --version                 what was built
 *   ps1-core --check [--game FILE]     start the emulator and say "ok"; with a game, run two seconds of it as fast as
 *                                      they go and say how long that took: proves this machine can run it, and how well
 *   ps1-core --free DIR                free bytes in a folder (Node 8 cannot ask)
 *   ps1-core --system DIR --game FILE [--card FILE] [--state FILE] [--resume] [--var key=value]...
 *
 * A packet is one byte of type, four bytes of length (little endian), then that many bytes.
 *
 *   to the core                                    from the core
 *   T  the app is still there                      h  hello          JSON
 *   R  u8 1 run, 0 hold                            g  game loaded    JSON (or why it did not load)
 *   P  u8 port, u8 kind (0 none, 1 digital,        f  picture        u16 w, u16 h, u32 number, then RGBA
 *      2 DualShock), u16 buttons, i16 lx ly rx ry  a  sound          S16LE stereo, 44100 Hz
 *   S  save the state now                          t  figures        JSON, once a second
 *   X  reset the console                           s  state saved    JSON
 *   C  u8 change to disc N                         d  disc changed   JSON
 *   A  u8 1 sound wanted, 0 not                    l  a line for the log
 *   V  "key=value", an emulator option             e  ended          JSON
 *   Q  u8 1 save the state first; then leave
 *
 * Rules it keeps, because the head unit is a car part:
 *  - It never blocks on the app. Sound and log lines wait in a queue with a ceiling; a picture is only queued when the
 *    one before it has gone out, otherwise it is dropped (and counted).
 *  - It stops by itself when the app goes quiet for three seconds, and leaves when the connection closes.
 *  - It writes little: the memory card when the game has changed it, the state only when the app asks (when the game
 *    is left, and every two minutes of play), and that by a thread of its own, so the game does not wait for the disk.
 *  - A crash here must not look like a crash to the head unit: no core dump, fatal signals end the program plainly.
 *
 * MIT, see ../LICENSE. PCSX-ReARMed, which it is linked with, is GPL: see ../NOTICE.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/statvfs.h>

#include "libretro.h"
#include "revision.h"

#define PROTO 1
#define MAX_W 1024
#define MAX_H 512
#define STATE_MAGIC 0x53315350u          /* "PS1S" */
#define SILENCE_NS (3000LL * 1000000LL)   /* the app says T twice a second */
#define QUEUE_MAX (1 << 20)               /* sound and log lines waiting to go out */
#define PAD_PORTS 2

int mgu_cpu_ok(void);
extern char CdromId[10];
extern char CdromLabel[33];

/* ------------------------------------------------------------------ time */

static int64_t now_ns(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000000000LL + t.tv_nsec;
}

/* ------------------------------------------------------------------ the way out */

struct chunk {
    struct chunk *next;
    size_t len, off;
    uint8_t *data;
    int fixed;                              /* the picture: one buffer, used again and again */
};

static int out_fd = -1;
static struct chunk *q_head, *q_tail;
static size_t q_bytes;                      /* without the picture */
static pthread_mutex_t q_lock = PTHREAD_MUTEX_INITIALIZER;
static unsigned long lost_sound, lost_lines;

static uint8_t *frame_mem;                  /* 64-byte aligned; the packet starts at +3 so the pixels start at +16 */
static struct chunk frame_chunk;
static int frame_queued;

static void q_push(struct chunk *c)
{
    c->next = NULL;
    if (q_tail) q_tail->next = c; else q_head = c;
    q_tail = c;
}

/* One packet. `droppable` packets are thrown away when the app is not taking them. */
static void q_add(char type, const void *data, size_t len, int droppable)
{
    struct chunk *c;
    if (out_fd < 0) return;
    pthread_mutex_lock(&q_lock);
    if (droppable && q_bytes + len > QUEUE_MAX) {
        if (type == 'a') lost_sound++; else lost_lines++;
        pthread_mutex_unlock(&q_lock);
        return;
    }
    c = malloc(sizeof(*c) + 5 + len);
    if (c) {
        c->data = (uint8_t *)(c + 1);
        c->len = 5 + len;
        c->off = 0;
        c->fixed = 0;
        c->data[0] = (uint8_t)type;
        c->data[1] = (uint8_t)len; c->data[2] = (uint8_t)(len >> 8);
        c->data[3] = (uint8_t)(len >> 16); c->data[4] = (uint8_t)(len >> 24);
        if (len) memcpy(c->data + 5, data, len);
        q_bytes += c->len;
        q_push(c);
    }
    pthread_mutex_unlock(&q_lock);
}

static void q_text(char type, const char *fmt, ...)
{
    char buf[1024];
    va_list ap;
    int n;
    va_start(ap, fmt);
    n = vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if (n >= (int)sizeof(buf)) n = sizeof(buf) - 1;
    q_add(type, buf, (size_t)n, type == 'l');
}

/* Write what fits. Returns 0, or -1 when the app is gone. */
static int q_flush(void)
{
    int gone = 0;
    pthread_mutex_lock(&q_lock);
    while (q_head) {
        struct chunk *c = q_head;
        ssize_t n = write(out_fd, c->data + c->off, c->len - c->off);
        if (n < 0) {
            if (errno == EINTR) continue;
            if (errno != EAGAIN && errno != EWOULDBLOCK) gone = 1;
            break;
        }
        c->off += (size_t)n;
        if (c->off < c->len) break;
        q_head = c->next;
        if (!q_head) q_tail = NULL;
        if (c->fixed) frame_queued = 0;
        else { q_bytes -= c->len; free(c); }
    }
    pthread_mutex_unlock(&q_lock);
    return gone ? -1 : 0;
}

/* At the end: give what is waiting up to `ms` to leave. */
static void q_drain(int ms)
{
    int64_t until = now_ns() + (int64_t)ms * 1000000LL;
    while (q_head && now_ns() < until) {
        struct pollfd p = { out_fd, POLLOUT, 0 };
        if (q_flush() < 0) return;
        if (q_head) poll(&p, 1, 50);
    }
}

/* ------------------------------------------------------------------ text helpers */

static void jstr(char *out, size_t cap, const char *s)
{
    size_t o = 0;
    for (; s && *s && o + 7 < cap; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = (char)c; }
        else if (c < 0x20) o += (size_t)snprintf(out + o, cap - o, "\\u%04x", c);
        else out[o++] = (char)c;
    }
    out[o] = 0;
}

static char last_err[256];

static void note(const char *fmt, ...)
{
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    fprintf(stderr, "ps1-core: %s\n", buf);
    q_add('l', buf, strlen(buf), 1);
}

static void core_log(enum retro_log_level level, const char *fmt, ...)
{
    char buf[1024];
    va_list ap;
    size_t n;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    n = strlen(buf);
    while (n && (buf[n - 1] == '\n' || buf[n - 1] == '\r')) buf[--n] = 0;
    if (!n) return;
    fprintf(stderr, "%s\n", buf);
    if (level >= RETRO_LOG_WARN) q_add('l', buf, n, 1);
    if (level >= RETRO_LOG_ERROR) snprintf(last_err, sizeof(last_err), "%s", buf);
}

/* ------------------------------------------------------------------ emulator options */

struct var { char key[64]; char value[128]; int set; };
static struct var vars[160];
static int n_vars;
static bool vars_updated;

static struct var *var_find(const char *key)
{
    int i;
    for (i = 0; i < n_vars; i++) if (!strcmp(vars[i].key, key)) return &vars[i];
    return NULL;
}

/* `set` 1: asked for by the app, wins. `set` 0: the emulator's own default, only when nothing was asked. */
static void var_put(const char *key, const char *value, int set)
{
    struct var *v = var_find(key);
    if (!key[0] || strlen(key) >= sizeof(v->key) || strlen(value) >= sizeof(v->value)) return;
    if (!v) {
        if (n_vars >= (int)(sizeof(vars) / sizeof(vars[0]))) return;
        v = &vars[n_vars++];
        snprintf(v->key, sizeof(v->key), "%s", key);
        v->set = 0;
        v->value[0] = 0;
    } else if (!set && (v->set || v->value[0])) return;
    snprintf(v->value, sizeof(v->value), "%s", value);
    if (set) v->set = 1;
}

static void var_line(const char *kv, int set)
{
    char key[64];
    const char *eq = strchr(kv, '=');
    size_t n;
    if (!eq) return;
    n = (size_t)(eq - kv);
    if (n >= sizeof(key)) return;
    memcpy(key, kv, n);
    key[n] = 0;
    var_put(key, eq + 1, set);
}

static void vars_defaults(const struct retro_core_options_v2 *o)
{
    const struct retro_core_option_v2_definition *d;
    if (!o || !o->definitions) return;
    for (d = o->definitions; d->key; d++)
        if (d->default_value) var_put(d->key, d->default_value, 0);
}

/* ------------------------------------------------------------------ what the emulator asks of us */

static const char *system_dir = ".";
static char save_dir[1024] = ".";
static enum retro_pixel_format pix_fmt = RETRO_PIXEL_FORMAT_0RGB1555;
static double core_fps = 60.0;
static int fps_changed;
static struct retro_disk_control_ext_callback dc;
static int have_dc;
static retro_audio_buffer_status_callback_t buf_status;

static bool env_cb(unsigned cmd, void *data)
{
    switch (cmd) {
    case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
        ((struct retro_log_callback *)data)->log = core_log;
        return true;
    case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
        *(const char **)data = system_dir;
        return true;
    case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
        *(const char **)data = save_dir;
        return true;
    case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
        enum retro_pixel_format f = *(const enum retro_pixel_format *)data;
        if (f != RETRO_PIXEL_FORMAT_XRGB8888 && f != RETRO_PIXEL_FORMAT_RGB565) return false;
        pix_fmt = f;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_CAN_DUPE:
        *(bool *)data = true;
        return true;
    case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS:
        return true;
    case RETRO_ENVIRONMENT_GET_VARIABLE: {
        struct retro_variable *rv = data;
        struct var *v = rv && rv->key ? var_find(rv->key) : NULL;
        if (!v || !v->value[0]) { if (rv) rv->value = NULL; return false; }
        rv->value = v->value;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
        *(bool *)data = vars_updated;
        vars_updated = false;
        return true;
    case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION:
        *(unsigned *)data = 2;
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2:
        vars_defaults(data);
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2_INTL:
        if (data) vars_defaults(((const struct retro_core_options_v2_intl *)data)->us);
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY:
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK:
    case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
    case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
    case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
    case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
    case RETRO_ENVIRONMENT_SET_GEOMETRY:
    case RETRO_ENVIRONMENT_SET_MINIMUM_AUDIO_LATENCY:
        return true;
    case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO: {
        const struct retro_system_av_info *av = data;
        if (av && av->timing.fps > 20.0 && av->timing.fps < 80.0 && av->timing.fps != core_fps) {
            core_fps = av->timing.fps;
            fps_changed = 1;
        }
        return true;
    }
    case RETRO_ENVIRONMENT_GET_MESSAGE_INTERFACE_VERSION:
        *(unsigned *)data = 1;
        return true;
    case RETRO_ENVIRONMENT_SET_MESSAGE: {
        const struct retro_message *m = data;
        if (m && m->msg) note("emulator: %s", m->msg);
        return true;
    }
    case RETRO_ENVIRONMENT_SET_MESSAGE_EXT: {
        const struct retro_message_ext *m = data;
        if (m && m->msg && m->type != RETRO_MESSAGE_TYPE_STATUS) note("emulator: %s", m->msg);
        return true;
    }
    case RETRO_ENVIRONMENT_GET_DISK_CONTROL_INTERFACE_VERSION:
        *(unsigned *)data = 1;
        return true;
    case RETRO_ENVIRONMENT_SET_DISK_CONTROL_EXT_INTERFACE:
        if (data) { dc = *(const struct retro_disk_control_ext_callback *)data; have_dc = 1; }
        return true;
    case RETRO_ENVIRONMENT_SET_AUDIO_BUFFER_STATUS_CALLBACK:
        buf_status = data ? ((const struct retro_audio_buffer_status_callback *)data)->callback : NULL;
        return true;
    default:
        return false;
    }
}

/* ------------------------------------------------------------------ picture */

static unsigned long frames_run, frames_out, frames_lost, frames_same, frames_seen;
static unsigned last_w, last_h;

static void video_cb(const void *data, unsigned w, unsigned h, size_t pitch)
{
    uint8_t *px;
    uint32_t len;
    unsigned x, y;
    if (!data) { frames_same++; return; }               /* nothing changed on the console's screen */
    if (!w || !h || w > MAX_W || h > MAX_H) return;
    last_w = w;
    last_h = h;
    frames_seen++;
    if (!frame_mem) return;                             /* --check: the pictures are counted, not sent */
    pthread_mutex_lock(&q_lock);
    if (frame_queued && frame_chunk.off) {              /* the one before is still on its way */
        frames_lost++;
        pthread_mutex_unlock(&q_lock);
        return;
    }
    px = frame_mem + 16;
    if (pix_fmt == RETRO_PIXEL_FORMAT_XRGB8888) {
        for (y = 0; y < h; y++) {
            const uint32_t *s = (const uint32_t *)((const uint8_t *)data + (size_t)y * pitch);
            uint32_t *d = (uint32_t *)(px + (size_t)y * w * 4);
            for (x = 0; x < w; x++) {
                uint32_t p = s[x];
                d[x] = 0xff000000u | ((p & 0xffu) << 16) | (p & 0xff00u) | ((p >> 16) & 0xffu);
            }
        }
    } else {
        for (y = 0; y < h; y++) {
            const uint16_t *s = (const uint16_t *)((const uint8_t *)data + (size_t)y * pitch);
            uint32_t *d = (uint32_t *)(px + (size_t)y * w * 4);
            for (x = 0; x < w; x++) {
                uint32_t p = s[x];
                uint32_t r = (p >> 11) & 31, g = (p >> 5) & 63, b = p & 31;
                d[x] = 0xff000000u | (((b << 3) | (b >> 2)) << 16) | (((g << 2) | (g >> 4)) << 8) | ((r << 3) | (r >> 2));
            }
        }
    }
    len = 8 + w * h * 4;
    frame_mem[3] = 'f';
    frame_mem[4] = (uint8_t)len; frame_mem[5] = (uint8_t)(len >> 8);
    frame_mem[6] = (uint8_t)(len >> 16); frame_mem[7] = (uint8_t)(len >> 24);
    frame_mem[8] = (uint8_t)w; frame_mem[9] = (uint8_t)(w >> 8);
    frame_mem[10] = (uint8_t)h; frame_mem[11] = (uint8_t)(h >> 8);
    frame_mem[12] = (uint8_t)frames_run; frame_mem[13] = (uint8_t)(frames_run >> 8);
    frame_mem[14] = (uint8_t)(frames_run >> 16); frame_mem[15] = (uint8_t)(frames_run >> 24);
    frame_chunk.data = frame_mem + 3;
    frame_chunk.len = 5 + len;
    frame_chunk.off = 0;
    frame_chunk.fixed = 1;
    if (frame_queued) frames_lost++;                    /* waiting but not begun: the newer picture takes its place */
    else { q_push(&frame_chunk); frame_queued = 1; }
    frames_out++;
    pthread_mutex_unlock(&q_lock);
}

/* ------------------------------------------------------------------ sound */

static int16_t sound_buf[2 * 8192];
static size_t sound_n;                                  /* frames (pairs) */
static int sound_on = 1;
static pthread_mutex_t sound_lock = PTHREAD_MUTEX_INITIALIZER;

static size_t audio_batch_cb(const int16_t *data, size_t frames)
{
    size_t room;
    pthread_mutex_lock(&sound_lock);
    room = sizeof(sound_buf) / 4 - sound_n;
    if (frames > room) frames = room;
    memcpy(sound_buf + sound_n * 2, data, frames * 4);
    sound_n += frames;
    pthread_mutex_unlock(&sound_lock);
    return frames;
}

static void audio_cb(int16_t l, int16_t r)
{
    int16_t s[2];
    s[0] = l; s[1] = r;
    audio_batch_cb(s, 1);
}

static void sound_send(void)
{
    pthread_mutex_lock(&sound_lock);
    if (sound_n && sound_on) q_add('a', sound_buf, sound_n * 4, 1);
    sound_n = 0;
    pthread_mutex_unlock(&sound_lock);
}

/* ------------------------------------------------------------------ gamepads */

struct pad { unsigned kind; uint16_t buttons; int16_t axis[4]; };
static struct pad pads[PAD_PORTS];
static unsigned pad_kind_now[PAD_PORTS];

static void input_poll_cb(void) {}

static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id)
{
    const struct pad *p;
    if (port >= PAD_PORTS) return 0;
    p = &pads[port];
    switch (device & RETRO_DEVICE_MASK) {
    case RETRO_DEVICE_JOYPAD:
        if (id == RETRO_DEVICE_ID_JOYPAD_MASK) return (int16_t)p->buttons;
        return id < 16 ? (int16_t)((p->buttons >> id) & 1) : 0;
    case RETRO_DEVICE_ANALOG:
        if (index == RETRO_DEVICE_INDEX_ANALOG_LEFT && id < 2) return p->axis[id];
        if (index == RETRO_DEVICE_INDEX_ANALOG_RIGHT && id < 2) return p->axis[2 + id];
        if (index == RETRO_DEVICE_INDEX_ANALOG_BUTTON && id < 16) return ((p->buttons >> id) & 1) ? 0x7fff : 0;
        return 0;
    default:
        return 0;
    }
}

static void pads_apply(void)
{
    unsigned i;
    for (i = 0; i < PAD_PORTS; i++) {
        unsigned dev;
        if (pads[i].kind == pad_kind_now[i]) continue;
        pad_kind_now[i] = pads[i].kind;
        dev = pads[i].kind == 2 ? RETRO_DEVICE_SUBCLASS(RETRO_DEVICE_ANALOG, 1)
            : pads[i].kind == 1 ? RETRO_DEVICE_JOYPAD : RETRO_DEVICE_NONE;
        retro_set_controller_port_device(i, dev);
    }
}

/* ------------------------------------------------------------------ files: memory card and state */

static int write_whole(const char *path, const void *a, size_t an, const void *b, size_t bn)
{
    char tmp[1100];
    int fd, ok;
    if (snprintf(tmp, sizeof(tmp), "%s.tmp", path) >= (int)sizeof(tmp)) return -1;
    fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0) return -1;
    ok = (!an || write(fd, a, an) == (ssize_t)an) && (!bn || write(fd, b, bn) == (ssize_t)bn);
    if (ok && fsync(fd) != 0) ok = 0;
    if (close(fd) != 0) ok = 0;
    if (!ok || rename(tmp, path) != 0) { unlink(tmp); return -1; }
    return 0;
}

static const char *card_path, *state_path;
static uint8_t *card_ptr, *card_shadow;
static size_t card_len;
static int card_dirty;
static int64_t card_changed_at;
static unsigned long card_writes;

static void card_open(void)
{
    card_ptr = retro_get_memory_data(RETRO_MEMORY_SAVE_RAM);
    card_len = retro_get_memory_size(RETRO_MEMORY_SAVE_RAM);
    if (!card_ptr || !card_len) { card_ptr = NULL; card_len = 0; return; }
    card_shadow = malloc(card_len);
    if (!card_shadow) { card_ptr = NULL; card_len = 0; return; }
    if (card_path) {
        FILE *f = fopen(card_path, "rb");
        if (f) {
            uint8_t *t = malloc(card_len + 1);
            size_t n = t ? fread(t, 1, card_len + 1, f) : 0;
            if (n == card_len) memcpy(card_ptr, t, card_len);
            else note("memory card %s has %lu bytes, not %lu: starting an empty one", card_path, (unsigned long)n,
                      (unsigned long)card_len);
            free(t);
            fclose(f);
        }
    }
    memcpy(card_shadow, card_ptr, card_len);
}

/* Called once a second while the game runs, and with `now` 0 to write at once. */
static void card_check(int64_t now)
{
    if (!card_ptr || !card_path) return;
    if (memcmp(card_shadow, card_ptr, card_len) != 0) {
        memcpy(card_shadow, card_ptr, card_len);
        card_dirty = 1;
        card_changed_at = now;
        if (now) return;                                /* still being written to: wait for it to settle */
    }
    if (!card_dirty || (now && now - card_changed_at < 1500LL * 1000000LL)) return;
    if (write_whole(card_path, card_shadow, card_len, NULL, 0) == 0) { card_dirty = 0; card_writes++; }
    else note("cannot write the memory card %s: %s", card_path, strerror(errno));
}

static unsigned disc_now(void) { return have_dc && dc.get_image_index ? dc.get_image_index() : 0; }
static unsigned disc_count(void) { return have_dc && dc.get_num_images ? dc.get_num_images() : 1; }

static int disc_set(unsigned i)
{
    if (!have_dc || !dc.set_eject_state || !dc.set_image_index || i >= disc_count()) return -1;
    dc.set_eject_state(true);
    if (!dc.set_image_index(i)) { dc.set_eject_state(false); return -1; }
    dc.set_eject_state(false);
    return 0;
}

static uint8_t *state_buf;
static size_t state_len;

/* A state is 4 MB, and writing that many bytes for good takes the head unit's storage a moment: longer than a frame.
 * So while the game runs a state is made here (a copy of the console's memory: quick) and written by a thread. */
static uint32_t state_head[4];
static pthread_t state_thread;
static int state_thread_on;                 /* a writer was started and has not been waited for yet */
static int state_writing;                   /* ... and it is still at it */
static int state_write_err;                 /* what it failed with, 0 when it went well */
static unsigned long state_frame = ~0UL;    /* frames_run when the state on the disk was made */

static void *state_writer(void *arg)
{
    (void)arg;
    state_write_err = write_whole(state_path, state_head, sizeof(state_head), state_buf, state_len) == 0 ? 0
        : errno ? errno : EIO;
    __atomic_store_n(&state_writing, 0, __ATOMIC_SEQ_CST);
    return NULL;
}

/* The writer, when it is done (or, with wait, once it is): 1 and how it went in *ok; 0 when there is none to hear of. */
static int state_reap(int wait, int *ok)
{
    if (!state_thread_on) return 0;
    if (!wait && __atomic_load_n(&state_writing, __ATOMIC_SEQ_CST)) return 0;
    pthread_join(state_thread, NULL);
    state_thread_on = 0;
    if (state_write_err) {
        note("cannot write the state %s: %s", state_path, strerror(state_write_err));
        state_frame = ~0UL;
    }
    *ok = !state_write_err;
    return 1;
}

/* Saves where the game is. background: a thread writes it while the game goes on, and state_reap() tells the end
 * of it. Returns 0: written (or, in the background, being written); 1: the state on the disk is this one already,
 * or the one before is still being written; -1: it could not be made or written. */
static int state_save(int background)
{
    int ok;
    if (!state_path || !state_buf) return -1;
    if (state_thread_on) {
        if (background && __atomic_load_n(&state_writing, __ATOMIC_SEQ_CST)) return 1;
        state_reap(1, &ok);
    }
    if (frames_run == state_frame) return 1;
    memset(state_buf, 0, state_len);
    if (!retro_serialize(state_buf, state_len)) { note("the emulator could not make a state"); return -1; }
    state_head[0] = STATE_MAGIC; state_head[1] = 1; state_head[2] = disc_now(); state_head[3] = (uint32_t)state_len;
    state_frame = frames_run;
    if (background) {
        state_write_err = 0;
        __atomic_store_n(&state_writing, 1, __ATOMIC_SEQ_CST);
        if (pthread_create(&state_thread, NULL, state_writer, NULL) == 0) { state_thread_on = 1; return 0; }
        __atomic_store_n(&state_writing, 0, __ATOMIC_SEQ_CST);     /* no thread to be had: written here */
    }
    if (write_whole(state_path, state_head, sizeof(state_head), state_buf, state_len) != 0) {
        note("cannot write the state %s: %s", state_path, strerror(errno));
        state_frame = ~0UL;
        return -1;
    }
    return 0;
}

static int state_load(void)
{
    uint32_t head[4];
    FILE *f;
    int ok = 0;
    if (!state_path || !state_buf) return 0;
    f = fopen(state_path, "rb");
    if (!f) return 0;
    if (fread(head, 1, sizeof(head), f) == sizeof(head) && head[0] == STATE_MAGIC && head[1] == 1
        && head[3] == state_len && fread(state_buf, 1, state_len, f) == state_len) {
        if (head[2] != disc_now()) disc_set(head[2]);
        ok = retro_unserialize(state_buf, state_len) ? 1 : 0;
        if (ok) state_frame = frames_run;               /* the state on the disk is where the game stands */
        else note("the saved state did not load: starting the game from the beginning");
    } else note("the saved state is of another kind: starting the game from the beginning");
    fclose(f);
    return ok;
}

/* ------------------------------------------------------------------ packets from the app */

static int running, want_exit, save_on_exit = 1, app_gone;
static int64_t last_heard, next_frame, frame_ns;
static int swap_to = -1, swap_in;

static void send_disc(void)
{
    q_text('d', "{\"disc\":%u,\"discs\":%u}", disc_now(), disc_count());
}

static void packet(int type, const uint8_t *p, size_t n)
{
    switch (type) {
    case 'T':
        break;
    case 'R':
        if (n < 1) break;
        if (p[0] && !running) { running = 1; next_frame = now_ns(); }
        else if (!p[0] && running) { running = 0; card_check(0); }
        break;
    case 'P':
        if (n >= 12 && p[0] < PAD_PORTS) {
            struct pad *d = &pads[p[0]];
            int i;
            d->kind = p[1] > 2 ? 0 : p[1];
            d->buttons = (uint16_t)(p[2] | (p[3] << 8));
            for (i = 0; i < 4; i++) d->axis[i] = (int16_t)(p[4 + i * 2] | (p[5 + i * 2] << 8));
        }
        break;
    case 'S': {
        /* (the answer to one written in the background comes when it is written: the main loop) */
        int r = state_save(1);
        card_check(0);
        if (r) q_text('s', "{\"ok\":%s,\"bytes\":%lu}", r > 0 ? "true" : "false", (unsigned long)(r > 0 ? state_len + 16 : 0));
        break;
    }
    case 'X':
        retro_reset();
        break;
    case 'C':
        if (n >= 1 && p[0] < disc_count() && have_dc && dc.set_eject_state) {
            dc.set_eject_state(true);                   /* the lid stays open for a second, as a hand would do it */
            swap_to = p[0];
            swap_in = 60;
        }
        break;
    case 'A':
        if (n >= 1) sound_on = p[0] ? 1 : 0;
        break;
    case 'V': {
        char kv[200];
        if (!n || n >= sizeof(kv)) break;
        memcpy(kv, p, n);
        kv[n] = 0;
        var_line(kv, 1);
        vars_updated = true;
        break;
    }
    case 'Q':
        save_on_exit = n >= 1 ? p[0] : 1;
        want_exit = 1;
        break;
    default:
        break;
    }
}

static uint8_t in_buf[8192];
static size_t in_n;

static void read_input(void)
{
    for (;;) {
        ssize_t r = read(0, in_buf + in_n, sizeof(in_buf) - in_n);
        size_t at = 0;
        if (r < 0) {
            if (errno == EINTR) continue;
            if (errno != EAGAIN && errno != EWOULDBLOCK) app_gone = 1;
            return;
        }
        if (r == 0) { app_gone = 1; return; }
        in_n += (size_t)r;
        last_heard = now_ns();
        while (in_n - at >= 5) {
            size_t len = (size_t)in_buf[at + 1] | ((size_t)in_buf[at + 2] << 8) | ((size_t)in_buf[at + 3] << 16)
                | ((size_t)in_buf[at + 4] << 24);
            if (len > sizeof(in_buf) - 5) { note("a packet of %lu bytes: not ours", (unsigned long)len); app_gone = 1; return; }
            if (in_n - at < 5 + len) break;
            packet(in_buf[at], in_buf + at + 5, len);
            at += 5 + len;
        }
        if (at) { memmove(in_buf, in_buf + at, in_n - at); in_n -= at; }
    }
}

/* ------------------------------------------------------------------ staying out of trouble */

static void on_fatal(int sig)
{
    static const char msg[] = "ps1-core: fatal signal, leaving\n";
    ssize_t r = write(2, msg, sizeof(msg) - 1);
    (void)r;
    _exit(100 + (sig & 31));
}

static void on_term(int sig) { (void)sig; want_exit = 1; }

static void be_careful(void)
{
    static uint8_t alt[65536];
    static const int fatal[] = { SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT, SIGSYS, SIGTRAP };
    struct rlimit none = { 0, 0 };
    struct sigaction sa;
    stack_t ss;
    size_t i;
    setrlimit(RLIMIT_CORE, &none);
    prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
    memset(&ss, 0, sizeof(ss));
    ss.ss_sp = alt;
    ss.ss_size = sizeof(alt);
    sigaltstack(&ss, NULL);
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_fatal;
    sa.sa_flags = SA_ONSTACK;
    for (i = 0; i < sizeof(fatal) / sizeof(fatal[0]); i++) sigaction(fatal[i], &sa, NULL);
    sa.sa_handler = on_term;
    sa.sa_flags = 0;
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
}

static void nonblock(int fd)
{
    int fl = fcntl(fd, F_GETFL);
    if (fl >= 0) fcntl(fd, F_SETFL, fl | O_NONBLOCK);
}

/* The emulator prints to standard output; that is our line to the app. Move the line away first. */
static void take_stdout(void)
{
    out_fd = fcntl(1, F_DUPFD_CLOEXEC, 10);
    dup2(2, 1);
    setvbuf(stdout, NULL, _IOLBF, 0);
}

static void core_start(void)
{
    /* Ours, not the emulator's to choose: the memory card comes through us, and only the first slot has one
     * (left to itself the emulator keeps a second card as a file of its own in the folder it is started in). */
    var_put("pcsx_rearmed_memcard1", "libretro", 1);
    var_put("pcsx_rearmed_memcard2", "none", 1);
    var_put("pcsx_rearmed_display_fps_v2", "disabled", 1);
    retro_set_environment(env_cb);
    retro_set_video_refresh(video_cb);
    retro_set_audio_sample(audio_cb);
    retro_set_audio_sample_batch(audio_batch_cb);
    retro_set_input_poll(input_poll_cb);
    retro_set_input_state(input_state_cb);
    retro_init();
}

/* ------------------------------------------------------------------ main */

#define CHECK_FRAMES 120

static int usage(void)
{
    fprintf(stderr, "ps1-core --version | --check [--system DIR] [--game FILE] | --free DIR | --system DIR --game FILE [--card FILE] [--state FILE]"
                    " [--resume] [--var key=value]...\n");
    return 64;
}

int main(int argc, char **argv)
{
    const char *game = NULL;
    struct retro_game_info info;
    struct retro_system_av_info av;
    char esc[1200], esc2[80];
    int resume = 0, resumed = 0, i;
    int64_t stat_at, run_ns = 0;
    unsigned long f0 = 0, o0 = 0, l0 = 0, late = 0, slips = 0;

    if (argc >= 2 && !strcmp(argv[1], "--version")) {
        printf("ps1-core %d PCSX-ReARMed %s lightrec\n", PROTO, REV);
        return 0;
    }
    if (argc >= 3 && !strcmp(argv[1], "--free")) {
        struct statvfs s;
        if (statvfs(argv[2], &s) != 0) { fprintf(stderr, "ps1-core: %s: %s\n", argv[2], strerror(errno)); return 1; }
        printf("%llu\n", (unsigned long long)s.f_bavail * (unsigned long long)s.f_frsize);
        return 0;
    }
    if (!mgu_cpu_ok()) {
        fprintf(stderr, "ps1-core: this processor lacks SSE4.2 or POPCNT, which the program was built for\n");
        return 65;
    }
    if (argc >= 2 && !strcmp(argv[1], "--check")) {
        char line[128];
        int n;
        be_careful();
        take_stdout();
        for (i = 2; i + 1 < argc; i += 2) {
            if (!strcmp(argv[i], "--system")) system_dir = argv[i + 1];
            else if (!strcmp(argv[i], "--game")) game = argv[i + 1];
        }
        core_start();
        n = snprintf(line, sizeof(line), "ok ps1-core %d PCSX-ReARMed %s\n", PROTO, REV);
        if (game) {
            /* with a game: two seconds of it as fast as they go, which tells that the recompiler's code runs
             * here, that pictures come of it, and how fast this machine is at it */
            int64_t t0;
            memset(&info, 0, sizeof(info));
            info.path = game;
            if (!retro_load_game(&info)) {
                fprintf(stderr, "ps1-core: check: %s did not load%s%s\n", game, last_err[0] ? ": " : "", last_err);
                _exit(3);
            }
            pads[0].kind = 2;
            pads_apply();
            t0 = now_ns();
            for (i = 0; i < CHECK_FRAMES; i++) { retro_run(); sound_n = 0; }
            n = snprintf(line, sizeof(line), "ok ps1-core %d PCSX-ReARMed %s: %d frames in %ld ms, %lu pictures of %ux%u\n",
                         PROTO, REV, CHECK_FRAMES, (long)((now_ns() - t0) / 1000000), frames_seen, last_w, last_h);
            if (!frames_seen) {
                fprintf(stderr, "ps1-core: check: %d frames of %s gave no picture\n", CHECK_FRAMES, game);
                _exit(4);
            }
        }
        if (write(out_fd, line, (size_t)n) != n) return 1;
        _exit(0);
    }

    for (i = 1; i < argc; i++) {
        const char *a = argv[i], *v = i + 1 < argc ? argv[i + 1] : NULL;
        if (!strcmp(a, "--resume")) resume = 1;
        else if (!v) return usage();
        else if (!strcmp(a, "--system")) { system_dir = v; i++; }
        else if (!strcmp(a, "--game")) { game = v; i++; }
        else if (!strcmp(a, "--card")) { card_path = v; i++; }
        else if (!strcmp(a, "--state")) { state_path = v; i++; }
        else if (!strcmp(a, "--var")) { var_line(v, 1); i++; }
        else return usage();
    }
    if (!game) return usage();
    if (geteuid() == 0 && !getenv("PS1_CORE_ALLOW_ROOT")) {
        fprintf(stderr, "ps1-core: will not run a game as root\n");
        return 77;
    }
    if (card_path) {
        const char *slash = strrchr(card_path, '/');
        if (slash && (size_t)(slash - card_path) < sizeof(save_dir)) {
            memcpy(save_dir, card_path, (size_t)(slash - card_path));
            save_dir[slash - card_path] = 0;
        }
    }

    be_careful();
    take_stdout();
    nonblock(0);
    nonblock(out_fd);
    if (posix_memalign((void **)&frame_mem, 64, 16 + (size_t)MAX_W * MAX_H * 4) != 0) frame_mem = NULL;

    core_start();
    q_text('h', "{\"proto\":%d,\"core\":\"PCSX-ReARMed\",\"rev\":\"%s\",\"cpu\":\"lightrec\"}", PROTO, REV);
    q_flush();

    memset(&info, 0, sizeof(info));
    info.path = game;
    last_err[0] = 0;
    if (!retro_load_game(&info)) {
        jstr(esc, sizeof(esc), last_err[0] ? last_err : "the emulator could not load this game");
        q_text('g', "{\"ok\":false,\"error\":\"%s\"}", esc);
        q_drain(2000);
        return 3;
    }
    pads[0].kind = 2;
    pads_apply();
    card_open();
    state_len = retro_serialize_size();
    state_buf = state_len ? malloc(state_len) : NULL;
    if (resume) resumed = state_load();
    retro_get_system_av_info(&av);
    if (av.timing.fps > 20.0 && av.timing.fps < 80.0) core_fps = av.timing.fps;
    frame_ns = (int64_t)(1e9 / core_fps);
    jstr(esc, sizeof(esc), CdromId);
    jstr(esc2, sizeof(esc2), CdromLabel);
    q_text('g', "{\"ok\":true,\"fps\":%.3f,\"rate\":%d,\"w\":%u,\"h\":%u,\"discs\":%u,\"disc\":%u,\"pal\":%s,"
                "\"resumed\":%s,\"card\":%lu,\"state\":%lu,\"id\":\"%s\",\"label\":\"%s\",\"rgb32\":%s}",
           core_fps, (int)av.timing.sample_rate, av.geometry.base_width, av.geometry.base_height, disc_count(), disc_now(),
           retro_get_region() == RETRO_REGION_PAL ? "true" : "false", resumed ? "true" : "false",
           (unsigned long)card_len, (unsigned long)state_len, esc, esc2,
           pix_fmt == RETRO_PIXEL_FORMAT_XRGB8888 ? "true" : "false");

    last_heard = stat_at = now_ns();
    while (!want_exit && !app_gone) {
        struct pollfd p[2];
        int64_t t, wait;

        read_input();
        if (app_gone || want_exit) break;
        t = now_ns();
        if (running && t - last_heard > SILENCE_NS) {       /* the app was put away, or is stuck */
            running = 0;
            note("the app has gone quiet: holding the game");
            state_save(1);
            card_check(0);
        }
        {
            int ok;
            if (state_reap(0, &ok))
                q_text('s', "{\"ok\":%s,\"bytes\":%lu}", ok ? "true" : "false", (unsigned long)(ok ? state_len + 16 : 0));
        }
        if (running && t >= next_frame) {
            int64_t a, behind = t - next_frame;
            if (swap_to >= 0 && --swap_in <= 0) {
                if (dc.set_image_index) dc.set_image_index((unsigned)swap_to);
                dc.set_eject_state(false);
                swap_to = -1;
                send_disc();
            }
            pads_apply();
            if (behind > frame_ns) late++;
            if (buf_status) buf_status(true, behind > frame_ns ? 0 : 50, behind > frame_ns);
            a = now_ns();
            retro_run();
            run_ns += now_ns() - a;
            frames_run++;
            sound_send();
            if (fps_changed) { fps_changed = 0; frame_ns = (int64_t)(1e9 / core_fps); }
            next_frame += frame_ns;
            t = now_ns();
            if (t - next_frame > 8 * frame_ns) { next_frame = t; slips++; }  /* too far behind to catch up: run slow */
        }
        if (t - stat_at >= 1000000000LL) {
            double sec = (double)(t - stat_at) / 1e9;
            if (running) card_check(t);
            q_text('t', "{\"run\":%d,\"fps\":%.1f,\"shown\":%.1f,\"lost\":%lu,\"busy\":%d,\"late\":%lu,\"slips\":%lu,"
                        "\"w\":%u,\"h\":%u,\"queue\":%lu,\"nosound\":%lu,\"want\":%.2f,\"cardw\":%lu}",
                   running, (double)(frames_run - f0) / sec, (double)(frames_out - o0) / sec, frames_lost - l0,
                   (int)((double)run_ns * 100.0 / (double)(t - stat_at)), late, slips, last_w, last_h,
                   (unsigned long)q_bytes, lost_sound, core_fps, card_writes);
            f0 = frames_run; o0 = frames_out; l0 = frames_lost;
            late = 0; slips = 0; run_ns = 0;
            stat_at = t;
        }
        if (q_flush() < 0) { app_gone = 1; break; }

        t = now_ns();
        wait = running ? next_frame - t : 200LL * 1000000LL;
        if (wait > 200LL * 1000000LL) wait = 200LL * 1000000LL;
        if (wait < 0) wait = 0;
        p[0].fd = 0; p[0].events = POLLIN; p[0].revents = 0;
        p[1].fd = out_fd; p[1].events = q_head ? POLLOUT : 0; p[1].revents = 0;
        {
            struct timespec ts;
            ts.tv_sec = (time_t)(wait / 1000000000LL);
            ts.tv_nsec = (long)(wait % 1000000000LL);
            ppoll(p, 2, &ts, NULL);
        }
    }

    card_check(0);
    {
        /* a state on its way to the disk gets there first; then the last one, when the game has run on since */
        int ok;
        state_reap(1, &ok);
        if (save_on_exit) state_save(0);
    }
    if (!app_gone) {
        q_text('e', "{\"why\":\"%s\"}", "quit");
        q_drain(1000);
    }
    _exit(0);
}
