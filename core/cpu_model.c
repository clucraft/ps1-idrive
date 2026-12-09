/*
 * cpu_model.c - what __builtin_cpu_init() and __builtin_cpu_supports() need at link time.
 *
 * The core (frontend/main.c, log_wrong_cpu) asks the compiler whether the processor has the instructions it was
 * built for. GCC and clang answer from two symbols that their own runtime libraries carry (libgcc, compiler-rt);
 * zig's compiler-rt does not have them, so they are here: the processor's features as CPUID reports them, in the
 * bit order both compilers use (compiler-rt, lib/builtins/cpu_model/x86.c, enum ProcessorFeatures).
 *
 * MIT (LICENSE at the repository's top).
 */
#if defined(__x86_64__) || defined(__i386__)
#include <cpuid.h>

enum { F_CMOV = 0, F_MMX, F_POPCNT, F_SSE, F_SSE2, F_SSE3, F_SSSE3, F_SSE4_1, F_SSE4_2, F_AVX, F_AVX2 };

struct cpu_model {
    unsigned int vendor, type, subtype;
    unsigned int features[1];
} __cpu_model;
unsigned int __cpu_features2[3];

int __cpu_indicator_init(void)
{
    unsigned int a, b, c, d, f = 0;
    if (__cpu_model.vendor) return 0;
    if (__get_cpuid(1, &a, &b, &c, &d)) {
        if (d & (1u << 15)) f |= 1u << F_CMOV;
        if (d & (1u << 23)) f |= 1u << F_MMX;
        if (d & (1u << 25)) f |= 1u << F_SSE;
        if (d & (1u << 26)) f |= 1u << F_SSE2;
        if (c & (1u << 0)) f |= 1u << F_SSE3;
        if (c & (1u << 9)) f |= 1u << F_SSSE3;
        if (c & (1u << 19)) f |= 1u << F_SSE4_1;
        if (c & (1u << 20)) f |= 1u << F_SSE4_2;
        if (c & (1u << 23)) f |= 1u << F_POPCNT;
        /* (AVX needs the operating system's say as well; nothing here is built for it) */
    }
    __cpu_model.features[0] = f;
    __cpu_model.vendor = 4;                            /* "other": only the features are asked for */
    return 0;
}

/* for the frontend: 1 when the processor has what this build uses (-march=silvermont: up to SSE4.2 and POPCNT) */
int mgu_cpu_ok(void)
{
    const unsigned int need = (1u << F_SSE2) | (1u << F_SSE3) | (1u << F_SSSE3) | (1u << F_SSE4_1) | (1u << F_SSE4_2) | (1u << F_POPCNT);
    __cpu_indicator_init();
    return (__cpu_model.features[0] & need) == need;
}
#else
int mgu_cpu_ok(void) { return 1; }
#endif
