'use strict';
/**
 * build.js - PCSX-ReARMed (vendor/pcsx_rearmed, unchanged) + ps1_core.c -> the emulator, a program of its own:
 *
 *   node core/build.js          (npm run build:core)        loader/ps1-core, for the head unit (and any x86-64 Linux)
 *   node core/build.js --check  builds into a temporary folder and says whether loader/ps1-core is what this source gives
 *
 * Why a program and not WebAssembly inside the app, as the NES and SNES apps have it: a PlayStation is some ten
 * times the work of an SNES, and the head unit's Node 8 runs WebAssembly without a recompiler for the console's
 * processor. As a program the core has one (lightrec), may use more than one of the head unit's four cores, and
 * does not count against the app's own limits. The game loader starts it (loader/core.js), as it starts the
 * gamepad's reader and the sound's player.
 *
 * The recipe:
 *   - zig as the C compiler for x86_64-linux-musl: one statically linked file that asks the head unit for no
 *     library at all (its C library is glibc 2.27, which nothing here has to match), built on any PC without a
 *     container. -march=silvermont asks for nothing the head unit's Atom A3960 lacks (no AVX; SSSE3 and SSE4.2
 *     are there, and the GPU plugin's vector code uses SSSE3).
 *   - The file list and the flags are the core's own Makefile and Makefile.libretro for "platform=unix" on
 *     x86-64: the lightrec recompiler with its own memory map, the "neon" GPU plugin in its SIMD build, the
 *     core's own sound, CHD images (libchdr, with the LZMA, zstd and miniz it carries), and the threads for
 *     the disc, the GPU and the sound, which the core's options switch on and off.
 *   - core/ps1_core.c is the frontend: libretro on one side, a stream of packets for the app on the other.
 *
 * Needs zig 0.14.1 (`pip install --target .cache/py14 ziglang==0.14.1`; or ZIG="path to zig"). Two builds give
 * the same bytes.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CORE = path.join(ROOT, 'vendor', 'pcsx_rearmed');
const WIN = process.platform === 'win32';
const TARGET = process.env.CORE_TARGET || 'x86_64-linux-musl';
const MARCH = process.env.CORE_MARCH || 'silvermont';
const OPT = process.env.OPT || '-O2';
const OUT = 'ps1-core';

const LCHDR = 'deps/libchdr', LZMA = LCHDR + '/deps/lzma-26.02', ZSTD = LCHDR + '/deps/zstd-1.5.7', MINIZ = LCHDR + '/deps/miniz-3.1.2';

/* every source, with the flags the Makefile gives that file alone */
const dir = (d, names, flags) => names.map((n) => ({ src: d + '/' + n + '.c', flags: flags || [] }));
const SOURCES = [].concat(
    dir('libpcsxcore', ['cdriso', 'cdrom', 'cheat', 'database', 'decode_xa', 'mdec', 'plugins', 'ppf', 'psxcommon', 'psxcounters', 'psxdma',
        'psxhw', 'psxinterpreter', 'psxmem', 'psxevents', 'r3000a', 'sio', 'spu', 'gpu', 'pad', 'gte', 'gte_nf', 'gte_divider']),
    dir('libpcsxcore', ['cdrom-async'], ['-DUSE_ASYNC_CDROM']),
    dir('libpcsxcore', ['psxbios'], ['-Wno-nonnull']),
    dir('libpcsxcore', ['misc'], ['-DBUILTIN_GPU=neon']),
    // the recompiler: lightrec, on GNU lightning
    dir('deps/lightrec/tlsf', ['tlsf']),
    dir('libpcsxcore/lightrec', ['plugin']),
    dir('libpcsxcore/lightrec', ['mem'], ['-D_GNU_SOURCE']),
    dir('deps/lightning/lib', ['jit_disasm', 'jit_memory', 'jit_names', 'jit_note', 'jit_print', 'jit_size', 'lightning'], ['-DHAVE_MMAP=P_HAVE_MMAP']),
    dir('deps/lightrec', ['blockcache', 'constprop', 'disassembler', 'emitter', 'interpreter', 'lightrec', 'memmanager', 'optimizer', 'regcache']),
    dir('libpcsxcore/new_dynarec', ['emu_if']),
    // sound
    dir('plugins/dfsound', ['dma', 'freeze', 'registers', 'spu', 'nullsnd'], ['-DUSE_ASYNC_SPU']),
    dir('plugins/dfsound', ['out'], ['-DUSE_ASYNC_SPU', '-DHAVE_LIBRETRO']),
    // the GPU
    dir('plugins/gpulib', ['gpu', 'vout_pl', 'prim', 'gpu_async'], ['-DUSE_ASYNC_GPU']),
    dir('plugins/gpu_neon', ['psx_gpu_if'], ['-DNEON_BUILD', '-DTEXTURE_CACHE_4BPP', '-DTEXTURE_CACHE_8BPP', '-DSIMD_BUILD']),
    dir('plugins/gpu_neon/psx_gpu', ['psx_gpu_simd'], ['-DSIMD_BUILD']),
    // CHD images
    dir(LCHDR + '/src', ['libchdr_bitstream', 'libchdr_cdrom', 'libchdr_chd', 'libchdr_codec_cdfl', 'libchdr_codec_cdlz', 'libchdr_codec_cdzl',
        'libchdr_codec_cdzs', 'libchdr_codec_flac', 'libchdr_codec_huff', 'libchdr_codec_lzma', 'libchdr_codec_zlib', 'libchdr_codec_zstd',
        'libchdr_flac', 'libchdr_huffman'], ['-I' + LZMA + '/include']),
    dir(LZMA + '/src', ['LzmaDec'], ['-I' + LZMA + '/include']),
    dir(ZSTD, ['zstddeclib']),
    dir(MINIZ, ['miniz'], ['-DMINIZ_NO_STDIO', '-DMINIZ_NO_DEFLATE_APIS', '-DMINIZ_NO_ARCHIVE_APIS']),
    // the core's libretro side
    dir('frontend', ['cspace', 'plugin']),
    dir('frontend', ['libretro'], ['-DUSE_ASYNC_CDROM', '-DUSE_ASYNC_GPU', '-DUSE_ASYNC_SPU']),
    dir('frontend', ['main'], ['-DBUILTIN_GPU=neon', '-DHAVE_RTHREADS']),
    dir('frontend', ['pcsxr-threads']),
    dir('deps/libretro-common/features', ['features_cpu'])
);
const CFLAGS = ['-Iinclude', '-ffast-math', '-DNDEBUG', '-ffunction-sections', '-fdata-sections',
    '-DP_HAVE_MMAP=1', '-DP_HAVE_POSIX_MEMALIGN=1', '-DDISABLE_MEM_LUTS=0',
    '-Ideps/lightning/include', '-Ideps/lightrec', '-Iinclude/lightning', '-Iinclude/lightrec', '-DLIGHTREC', '-DLIGHTREC_STATIC',
    '-DLIGHTREC_CUSTOM_MAP=1', '-DLIGHTREC_CODE_INV=0', '-DLIGHTREC_ENABLE_THREADED_COMPILER=0', '-DLIGHTREC_ENABLE_DISASSEMBLER=0', '-DLIGHTREC_NO_DEBUG=1',
    '-DGPU_NEON', '-DHAVE_CHD', '-I' + LCHDR + '/include', '-I' + MINIZ, '-DUSE_MINIZ',
    '-DHAVE_LIBRETRO', '-DNO_FRONTEND', '-Ideps/libretro-common/include', '-D_GNU_SOURCE',
    '-Wno-everything', '-fno-ident',
    // the emulator prints when it was built; a fixed answer keeps two builds of the same source the same file
    '-D__DATE__="-"', '-D__TIME__="-"'];

function zig() {
    if (process.env.ZIG) return process.env.ZIG.split(' ');
    const local = path.join(ROOT, '.cache', 'py14', 'ziglang', WIN ? 'zig.exe' : 'zig');
    return fs.existsSync(local) ? [local] : [WIN ? 'python' : 'python3', '-m', 'ziglang'];
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const slash = (p) => p.replace(/\\/g, '/');
/** the core's commit, as its own Makefile takes it (include/revision.h, GIT_VERSION) */
function revision() {
    const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: CORE, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : 'unknown';
}

/** compile every source to an object in objDir, `jobs` at a time: a Promise of the objects' paths */
function compile(sources, objDir, common, jobs) {
    const z = zig();
    let next = 0, failed = null, running = 0;
    const objs = sources.map((s) => path.join(objDir, (path.isAbsolute(s.src) ? 'front_' + path.basename(s.src) : s.src.replace(/[\\/]/g, '_')).replace(/\.c$/, '.o')));
    return new Promise((resolve, reject) => {
        const pump = () => {
            if (failed) { if (!running) reject(failed); return; }
            if (next >= sources.length) { if (!running) resolve(objs); return; }
            const i = next++, s = sources[i];
            // (an absolute source stays as it is: the frontend is not in the core's folder)
            const args = ['cc', '-target', TARGET, '-march=' + MARCH, OPT].concat(common, s.flags, ['-c', slash(s.src), '-o', slash(objs[i])]);
            running++;
            const p = spawn(z[0], z.slice(1).concat(args), { cwd: CORE, stdio: ['ignore', 'inherit', 'inherit'] });
            p.on('error', (e) => { failed = failed || e; });
            p.on('exit', (code) => {
                running--;
                if (code !== 0) failed = failed || new Error('zig cc failed on ' + s.src + ' (' + code + ')');
                pump();
            });
            if (running < jobs) pump();
        };
        pump();
    });
}

async function build(outDir, tmp, opts) {
    const rev = revision();
    const inc = path.join(tmp, 'inc');
    fs.mkdirSync(inc);
    // (the core's Makefile writes this into its own include/: here it stays out of the submodule)
    fs.writeFileSync(path.join(inc, 'revision.h'), '#define REV "' + rev + '"\n');
    const common = ['-I' + slash(inc), '-DGIT_VERSION="\\" ' + rev + '\\""'].concat(CFLAGS);
    const front = (opts.front || [{ src: slash(path.join(__dirname, 'ps1_core.c')), flags: ['-I' + slash(__dirname), '-Wall', '-Wno-unused-function'] }]);
    const own = [{ src: slash(path.join(__dirname, 'cpu_model.c')), flags: [] }];
    const objs = await compile(SOURCES.concat(own, front), tmp, common, Math.max(2, os.cpus().length));
    const out = path.join(outDir, OUT);
    const rsp = path.join(tmp, 'link.rsp');
    fs.writeFileSync(rsp, ['-target', TARGET, '-march=' + MARCH, '-static', '-s', '-Wl,--gc-sections', '-Wl,--build-id=none', '-o', slash(out)]
        .concat(objs.map(slash), ['-lm', '-lpthread']).map((a) => '"' + a.replace(/"/g, '\\"') + '"').join('\n'));
    const z = zig();
    const r = spawnSync(z[0], z.slice(1).concat(['cc', '@' + rsp]), { cwd: CORE, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('zig cc failed to link (' + (r.status === null ? r.signal || r.error : r.status) + ')');
    return out;
}

function rmrf(d) {
    fs.readdirSync(d).forEach((f) => {
        const p = path.join(d, f);
        try { if (fs.statSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); } catch (e) { /* left */ }
    });
    try { fs.rmdirSync(d); } catch (e) { /* left */ }
}

async function main(argv) {
    if (!fs.existsSync(path.join(CORE, 'libpcsxcore', 'r3000a.c'))) throw new Error('vendor/pcsx_rearmed is empty - run: git submodule update --init');
    const check = argv.indexOf('--check') >= 0;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps1-core-'));
    const o = argv.indexOf('--out');
    const outDir = check ? tmp : o >= 0 ? path.resolve(argv[o + 1]) : path.join(ROOT, 'loader');
    const f = argv.indexOf('--front');
    let differ = 0;
    try {
        const out = await build(outDir, tmp, { front: f >= 0 ? [{ src: slash(path.resolve(argv[f + 1])), flags: ['-I' + slash(__dirname)] }] : null });
        const own = path.join(ROOT, 'loader', OUT);
        if (check) {
            const same = fs.existsSync(own) && sha(own) === sha(out);
            if (!same) differ++;
            console.log('build: loader/' + OUT + (same ? ' is what this source gives' : ' is NOT what this source gives') + ' (SHA-256 ' + sha(out).slice(0, 16) + '...)');
        } else console.log('build: ' + path.relative(ROOT, out) + ', ' + fs.statSync(out).size + ' bytes, SHA-256 ' + sha(out) + ' (' + TARGET + ', ' + MARCH + ', ' + OPT + ', core ' + revision() + ')');
    } finally { rmrf(tmp); }
    return differ;
}

if (require.main === module) {
    main(process.argv.slice(2)).then((d) => process.exit(d ? 1 : 0), (e) => { console.error('build: ' + e.message); process.exit(1); });
}
module.exports = { SOURCES, CFLAGS, TARGET, MARCH, zig };
