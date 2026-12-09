/* padtest.c - "Pad Test", a PlayStation program written for this project.
 *
 * The one game the project may carry: it is ours. It shows every button and both sticks of the gamepad in port 1,
 * plays a tone while a face button is held, counts frames (so a stutter can be seen), and writes a small counter to
 * the memory card when START and SELECT are pressed together - enough to prove picture, sound, gamepad and saving.
 *
 * No library, no BIOS call, no interrupt: it talks to the console's hardware registers and nothing else, so it runs
 * the same with a real BIOS file and without one.
 *
 * Built by tools/build-padtest.js (zig cc for MIPS I, then a PS-EXE header). MIT, see ../LICENSE.
 */
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

#define R32(a) (*(volatile u32 *)(a))
#define R16(a) (*(volatile u16 *)(a))
#define R8(a) (*(volatile u8 *)(a))

#define GP0 R32(0x1F801810)
#define GP1 R32(0x1F801814)
#define I_STAT R32(0x1F801070)
#define I_MASK R32(0x1F801074)
#define JOY_DATA R8(0x1F801040)
#define JOY_STAT R32(0x1F801044)
#define JOY_MODE R16(0x1F801048)
#define JOY_CTRL R16(0x1F80104A)
#define JOY_BAUD R16(0x1F80104E)
#define SPU_VOICE(n, r) R16(0x1F801C00 + (n) * 16 + (r))
#define SPU_MAINVOL_L R16(0x1F801D80)
#define SPU_MAINVOL_R R16(0x1F801D82)
#define SPU_REVERB_L R16(0x1F801D84)
#define SPU_REVERB_R R16(0x1F801D86)
#define SPU_KON R32(0x1F801D88)
#define SPU_KOFF R32(0x1F801D8C)
#define SPU_ADDR R16(0x1F801DA6)
#define SPU_DATA R16(0x1F801DA8)
#define SPU_CNT R16(0x1F801DAA)
#define SPU_XFER R16(0x1F801DAC)
#define SPU_STAT R16(0x1F801DAE)

/* The compiler may ask for these by name. */
void *memset(void *d, int c, u32 n) { u8 *p = d; while (n--) *p++ = (u8)c; return d; }
void *memcpy(void *d, const void *s, u32 n) { u8 *p = d; const u8 *q = s; while (n--) *p++ = *q++; return d; }

/* ------------------------------------------------------------------ picture */

static void gp0(u32 v)
{
    int i;
    for (i = 0; i < 100000 && !(GP1 & (1u << 26)); i++) ;
    GP0 = v;
}

static int page;                                /* which of the two pictures is being drawn: 0 at y 0, 1 at y 240 */

static void rect(int x, int y, int w, int h, u32 bgr)
{
    gp0(0x60000000u | bgr);
    gp0(((u32)(y & 0xffff) << 16) | (u32)(x & 0xffff));
    gp0(((u32)h << 16) | (u32)w);
}

static void frame_begin(void)
{
    int top = page ? 240 : 0;
    gp0(0xE3000000u | ((u32)top << 10));                        /* drawing area, top left */
    gp0(0xE4000000u | ((u32)(top + 239) << 10) | 319u);         /* drawing area, bottom right */
    gp0(0xE5000000u | ((u32)top << 11));                        /* drawing offset */
    gp0(0x02000000u | 0x00201008u);                             /* fill: a dark blue */
    gp0(((u32)top << 16) | 0u);
    gp0((240u << 16) | 320u);
}

static void wait_vblank(void)
{
    int i;
    I_STAT = ~1u;
    for (i = 0; i < 2000000 && !(I_STAT & 1u); i++) ;
}

static void frame_end(void)
{
    wait_vblank();
    GP1 = 0x05000000u | ((u32)(page ? 240 : 0) << 10);          /* show the picture just drawn */
    page ^= 1;
}

static void video_init(void)
{
    GP1 = 0x00000000u;                                          /* reset */
    GP1 = 0x08000001u;                                          /* 320x240, NTSC, 15 bit */
    GP1 = 0x06C60260u;                                          /* horizontal range */
    GP1 = 0x07040010u;                                          /* vertical range */
    GP1 = 0x05000000u;
    gp0(0xE1000400u);                                           /* may draw to the shown picture, no dither */
    gp0(0xE6000000u);
    GP1 = 0x03000000u;                                          /* display on */
}

/* A 3x5 letter is five rows of three dots, top row first. */
#define G(a, b, c, d, e) (u16)(((a) << 12) | ((b) << 9) | ((c) << 6) | ((d) << 3) | (e))
static const u16 digits[10] = {
    G(7,5,5,5,7), G(2,6,2,2,7), G(7,1,7,4,7), G(7,1,7,1,7), G(5,5,7,1,1),
    G(7,4,7,1,7), G(7,4,7,5,7), G(7,1,1,1,1), G(7,5,7,5,7), G(7,5,7,1,7),
};
static const u16 letters[26] = {
    G(7,5,7,5,5), G(6,5,6,5,6), G(7,4,4,4,7), G(6,5,5,5,6), G(7,4,7,4,7), G(7,4,7,4,4), G(7,4,5,5,7),
    G(5,5,7,5,5), G(7,2,2,2,7), G(1,1,1,5,7), G(5,5,6,5,5), G(4,4,4,4,7), G(5,7,7,5,5), G(6,5,5,5,5),
    G(7,5,5,5,7), G(7,5,7,4,4), G(7,5,5,7,1), G(7,5,6,5,5), G(7,4,7,1,7), G(7,2,2,2,2), G(5,5,5,5,7),
    G(5,5,5,5,2), G(5,5,7,7,5), G(5,5,2,5,5), G(5,5,2,2,2), G(7,1,2,4,7),
};

static void text(int x, int y, int s, u32 bgr, const char *t)
{
    for (; *t; t++, x += 4 * s) {
        u16 g = 0;
        int row, col;
        if (*t >= '0' && *t <= '9') g = digits[*t - '0'];
        else if (*t >= 'A' && *t <= 'Z') g = letters[*t - 'A'];
        else if (*t == '-') g = G(0,0,7,0,0);
        for (row = 0; row < 5; row++)
            for (col = 0; col < 3; col++)
                if (g & (1u << (14 - row * 3 - col))) rect(x + col * s, y + row * s, s, s, bgr);
    }
}

static void number(int x, int y, int s, u32 bgr, u32 v, int places)
{
    char b[12];
    int i;
    for (i = places - 1; i >= 0; i--) { b[i] = (char)('0' + v % 10); v /= 10; }
    b[places] = 0;
    text(x, y, s, bgr, b);
}

static void hex2(int x, int y, int s, u32 bgr, u32 v)
{
    static const char h[] = "0123456789ABCDEF";
    char b[3];
    b[0] = h[(v >> 4) & 15]; b[1] = h[v & 15]; b[2] = 0;
    text(x, y, s, bgr, b);
}

/* ------------------------------------------------------------------ the serial port: gamepad and memory card */

static int acked;

static int xfer(int v)
{
    int i, r;
    JOY_CTRL |= 0x0010;                                         /* forget the last acknowledge */
    I_STAT = ~(1u << 7);
    JOY_DATA = (u8)v;
    for (i = 0; i < 3000 && !(JOY_STAT & 2u); i++) ;
    r = JOY_DATA;
    for (i = 0; i < 3000 && !(I_STAT & (1u << 7)); i++) ;
    acked = (I_STAT >> 7) & 1;
    return r;
}

static void sio_begin(void)
{
    int i;
    JOY_CTRL = 0x1003;                                          /* port 1 selected, acknowledge wanted */
    for (i = 0; i < 400; i++) (void)JOY_STAT;
}

static void sio_end(void)
{
    int i;
    JOY_CTRL = 0;
    for (i = 0; i < 400; i++) (void)JOY_STAT;
}

/* Sends `out` (n bytes, after the 01 that addresses the pad), keeps the answers. Returns the pad's kind, 0 for none. */
static int pad_cmd(const u8 *out, u8 *in, int n)
{
    int i, id;
    sio_begin();
    xfer(0x01);
    if (!acked) { sio_end(); return 0; }
    id = xfer(out[0]);
    xfer(n > 1 ? out[1] : 0);
    for (i = 0; i < 6; i++) in[i] = 0xff;
    for (i = 2; i < n && acked; i++) in[i - 2] = (u8)xfer(out[i]);
    sio_end();
    return id;
}

static void pad_analog(void)                                   /* what a game does to switch the sticks on */
{
    static const u8 enter[8] = { 0x43, 0x00, 0x01, 0x00, 0, 0, 0, 0 };
    static const u8 mode[8] = { 0x44, 0x00, 0x01, 0x03, 0, 0, 0, 0 };
    static const u8 leave[8] = { 0x43, 0x00, 0x00, 0x5A, 0x5A, 0x5A, 0x5A, 0x5A };
    u8 in[6];
    pad_cmd(enter, in, 4);
    pad_cmd(mode, in, 8);
    pad_cmd(leave, in, 8);
}

static int card_io(int write, int frame, u8 *d)
{
    int i, chk, end;
    sio_begin();
    xfer(0x81);
    if (!acked) { sio_end(); return 0; }
    xfer(write ? 0x57 : 0x52);
    xfer(0);
    xfer(0);
    xfer(frame >> 8);
    xfer(frame & 0xff);
    chk = (frame >> 8) ^ (frame & 0xff);
    if (write) {
        for (i = 0; i < 128; i++) { xfer(d[i]); chk ^= d[i]; }
        xfer(chk);
        xfer(0);
        xfer(0);
        end = xfer(0);
    } else {
        xfer(0);
        xfer(0);
        xfer(0);
        xfer(0);
        for (i = 0; i < 128; i++) d[i] = (u8)xfer(0);
        xfer(0);
        end = xfer(0);
    }
    sio_end();
    return end == 0x47;
}

/* ------------------------------------------------------------------ sound: one square wave */

static void sound_init(void)
{
    int i;
    SPU_CNT = 0;
    SPU_MAINVOL_L = 0x3fff;
    SPU_MAINVOL_R = 0x3fff;
    SPU_REVERB_L = 0;
    SPU_REVERB_R = 0;
    SPU_KOFF = 0x00ffffffu;
    SPU_XFER = 4;
    SPU_ADDR = 0x1010 >> 3;
    /* Two blocks of 28 samples each, high then low, looping for ever. */
    SPU_DATA = 0x0401; for (i = 0; i < 7; i++) SPU_DATA = 0x7777;
    SPU_DATA = 0x0301; for (i = 0; i < 7; i++) SPU_DATA = 0x9999;
    SPU_CNT = 0x0010;
    for (i = 0; i < 100000 && (SPU_STAT & 0x0400); i++) ;
    SPU_CNT = 0xC000;
    SPU_VOICE(0, 0) = 0x1800;
    SPU_VOICE(0, 2) = 0x1800;
    SPU_VOICE(0, 6) = 0x1010 >> 3;
    SPU_VOICE(0, 8) = 0x00ff;
    SPU_VOICE(0, 10) = 0x0000;
}

static void tone(int pitch)
{
    if (!pitch) { SPU_KOFF = 1; return; }
    SPU_VOICE(0, 4) = (u16)pitch;
    SPU_KON = 1;
}

/* ------------------------------------------------------------------ the screen */

#define GREY 0x00505050u
#define WHITE 0x00F0F0F0u
#define DIM 0x00909090u

static void key(int x, int y, int w, int h, int down, u32 lit, const char *label)
{
    rect(x, y, w, h, down ? lit : GREY);
    if (label) text(x + (w - (int)(label[1] ? 7 : 3) * 2) / 2 + 1, y + (h - 10) / 2, 2, down ? 0x00000000u : DIM, label);
}

static void stick(int x, int y, int ax, int ay, int down, int live)
{
    rect(x, y, 48, 48, down ? 0x0000C0F0u : GREY);
    rect(x + 2, y + 2, 44, 44, 0x00302010u);
    rect(x + 23, y + 4, 2, 40, 0x00403020u);
    rect(x + 4, y + 23, 40, 2, 0x00403020u);
    if (live) rect(x + 2 + (ax * 40) / 255, y + 2 + (ay * 40) / 255, 4, 4, WHITE);
}

void pad_main(void)
{
    u8 in[6], sector[128];
    static const u8 poll[8] = { 0x42, 0, 0, 0, 0, 0, 0, 0 };
    u32 frame = 0;
    int id = 0, was = 0, tone_was = 0, card = -1, saved = 0, both_was = 0, i;

    I_MASK = 0;                                                 /* nothing here uses an interrupt */
    JOY_CTRL = 0x0040;                                          /* reset the serial port */
    JOY_BAUD = 0x0088;
    JOY_MODE = 0x000D;
    JOY_CTRL = 0;
    video_init();
    sound_init();
    if (card_io(0, 1023, sector)) {
        card = 0;
        if (sector[0] == 'P' && sector[1] == 'A' && sector[2] == 'D') card = sector[8];
    }

    for (;;) {
        u32 b;
        int lx = 128, ly = 128, rx = 128, ry = 128, pitch = 0, analog, both;

        id = pad_cmd(poll, in, (id & 0xf0) == 0x70 ? 8 : 4);
        if ((id & 0xf0) == 0x40 && (frame & 63) == 1) pad_analog();   /* a DualShock starts with its sticks off */
        b = id ? (u32)(~(in[0] | (in[1] << 8)) & 0xffff) : 0;
        analog = (id & 0xf0) == 0x70 || (id & 0xf0) == 0x50;
        if (analog) { rx = in[2]; ry = in[3]; lx = in[4]; ly = in[5]; }

        frame_begin();
        text(16, 10, 3, WHITE, "PS1 PAD TEST");
        if (!id) text(16, 32, 2, 0x000080FFu, "NO PAD IN PORT 1");
        else {
            text(16, 32, 2, DIM, "PAD");
            hex2(48, 32, 2, WHITE, (u32)id);
            text(72, 32, 2, DIM, analog ? "STICKS ON" : "DIGITAL");
        }

        key(24, 52, 44, 14, (b >> 10) & 1, 0x0000C0F0u, "L1");
        key(72, 52, 36, 14, (b >> 8) & 1, 0x0000C0F0u, "L2");
        key(212, 52, 36, 14, (b >> 9) & 1, 0x0000C0F0u, "R2");
        key(252, 52, 44, 14, (b >> 11) & 1, 0x0000C0F0u, "R1");

        key(48, 76, 22, 22, (b >> 4) & 1, WHITE, "U");
        key(48, 124, 22, 22, (b >> 6) & 1, WHITE, "D");
        key(24, 100, 22, 22, (b >> 7) & 1, WHITE, "L");
        key(72, 100, 22, 22, (b >> 5) & 1, WHITE, "R");

        key(250, 76, 22, 22, (b >> 12) & 1, 0x0080E060u, "T");      /* triangle: green */
        key(250, 124, 22, 22, (b >> 14) & 1, 0x00F0A060u, "X");     /* cross: blue */
        key(226, 100, 22, 22, (b >> 15) & 1, 0x00C080F0u, "S");     /* square: pink */
        key(274, 100, 22, 22, (b >> 13) & 1, 0x004040F0u, "O");     /* circle: red */

        key(112, 82, 44, 14, b & 1, WHITE, "SE");
        key(164, 82, 44, 14, (b >> 3) & 1, WHITE, "ST");

        stick(104, 110, lx, ly, (b >> 1) & 1, analog);
        stick(168, 110, rx, ry, (b >> 2) & 1, analog);

        text(16, 172, 2, DIM, "FRAME");
        number(64, 172, 2, WHITE, frame, 6);
        text(16, 190, 2, DIM, "CARD");
        if (card < 0) text(56, 190, 2, 0x000080FFu, "NONE");
        else number(56, 190, 2, WHITE, (u32)card, 3);
        if (saved) { text(96, 190, 2, 0x0060E060u, "SAVED"); saved--; }
        text(176, 172, 2, DIM, "START AND SELECT");
        text(176, 190, 2, DIM, "WRITE THE CARD");
        rect((int)(frame % 304), 214, 16, 8, 0x0060E060u);          /* runs across in five seconds, evenly */
        rect((int)((frame * 4) % 304), 226, 16, 4, 0x00F0A060u);
        frame_end();

        if (b & (1u << 14)) pitch = 0x0400;
        else if (b & (1u << 13)) pitch = 0x0500;
        else if (b & (1u << 15)) pitch = 0x0600;
        else if (b & (1u << 12)) pitch = 0x0800;
        if (pitch != tone_was) { tone(pitch); tone_was = pitch; }

        both = (b & 9u) == 9u;
        if (both && !both_was) {
            for (i = 0; i < 128; i++) sector[i] = 0;
            sector[0] = 'P'; sector[1] = 'A'; sector[2] = 'D'; sector[3] = 'T'; sector[4] = 'E'; sector[5] = 'S';
            sector[6] = 'T';
            sector[8] = (u8)((card < 0 ? 0 : card) + 1);
            if (card_io(1, 1023, sector) && card_io(0, 1023, sector) && sector[0] == 'P') {
                card = sector[8];
                saved = 120;
            }
        }
        both_was = both;
        was = (int)b;
        (void)was;
        frame++;
    }
}

/* The first thing in the file the console jumps to. */
extern u8 __bss_start[], __bss_end[];

__attribute__((section(".text.start"), noreturn)) void _start(void)
{
    volatile u8 *p;
    for (p = __bss_start; p < (volatile u8 *)__bss_end; p++) *p = 0;
    pad_main();
    for (;;) ;
}
