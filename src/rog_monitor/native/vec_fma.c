/* Rog-Monitor vector FMA kernel for the CPU split benchmark.
 *
 *   vec_fma probe                 -> prints the modes this CPU can run ("scalar avx2 avx512")
 *   vec_fma <mode> <counter-file> -> runs <mode> forever, writing the MFLOP done so far as a
 *                                    little-endian uint64 at offset 0 of <counter-file>
 *
 * Modes (fp32, 10 independent chains so the FMA units stay busy):
 *   scalar  one float per instruction (mulss + addss), the baseline
 *   avx2    8 floats per instruction (vfmadd on ymm, needs AVX2 + FMA)
 *   avx512  16 floats per instruction (vfmadd on zmm, needs AVX-512F)
 *
 * Built once by rog_monitor.native_bench with the system C compiler and no -march flag: each
 * kernel asks for its own instruction set and the CPU is checked before it runs. It reads and
 * writes nothing else, needs no root and stops when it gets SIGTERM. */
#define _POSIX_C_SOURCE 200809L
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#if defined(__x86_64__) || defined(__i386__)
#include <immintrin.h>

static volatile float sink;

static int publish(int fd, uint64_t mflop) {
  unsigned char b[8];
  for (int i = 0; i < 8; i++) b[i] = (unsigned char)(mflop >> (8 * i));
  return pwrite(fd, b, 8, 0) == 8 ? 0 : -1;
}

/* Ten named accumulators (not an array): each one stays in its own register, so the chains run
 * in parallel instead of waiting on memory. OP(x) is one step of one chain. */
#define TEN(OP) do { OP(c0); OP(c1); OP(c2); OP(c3); OP(c4); OP(c5); OP(c6); OP(c7); OP(c8); OP(c9); } while (0)
#define KERNEL(T, SET1, STEP, SUM, ITERS, MFLOP)                                                \
  const T m = SET1(0.9999999f), a = SET1(1e-7f);                                                 \
  T c0 = SET1(1.f), c1 = SET1(2.f), c2 = SET1(3.f), c3 = SET1(4.f), c4 = SET1(5.f);             \
  T c5 = SET1(6.f), c6 = SET1(7.f), c7 = SET1(8.f), c8 = SET1(9.f), c9 = SET1(10.f);            \
  uint64_t done = 0;                                                                              \
  for (;;) {                                                                                      \
    for (long n = 0; n < (ITERS); n++) TEN(STEP);                                                 \
    sink = SUM(c0) + SUM(c1) + SUM(c2) + SUM(c3) + SUM(c4) + SUM(c5) + SUM(c6) + SUM(c7)         \
           + SUM(c8) + SUM(c9);                                                                   \
    done += (MFLOP);                                                                              \
    if (publish(fd, done)) return;                                                                \
  }

/* 2 flops (mul + add) x 10 chains = 20 flops per iteration; 2 500 000 iterations = 50 MFLOP. */
#define S_STEP(x) x = _mm_add_ss(_mm_mul_ss(x, m), a)
static void run_scalar(int fd) { KERNEL(__m128, _mm_set_ss, S_STEP, _mm_cvtss_f32, 2500000L, 50) }

/* 2 flops x 8 lanes x 10 chains = 160 flops per iteration; 625 000 iterations = 100 MFLOP. */
#define A2_STEP(x) x = _mm256_fmadd_ps(x, m, a)
__attribute__((target("avx2,fma"))) static void run_avx2(int fd) {
  KERNEL(__m256, _mm256_set1_ps, A2_STEP, _mm256_cvtss_f32, 625000L, 100)
}

/* 2 flops x 16 lanes x 10 chains = 320 flops per iteration; 312 500 iterations = 100 MFLOP. */
#define A5_STEP(x) x = _mm512_fmadd_ps(x, m, a)
__attribute__((target("avx512f"))) static void run_avx512(int fd) {
  KERNEL(__m512, _mm512_set1_ps, A5_STEP, _mm512_reduce_add_ps, 312500L, 100)
}

static int has(const char *mode) {
  __builtin_cpu_init();
  if (!strcmp(mode, "scalar")) return 1;
  if (!strcmp(mode, "avx2")) return __builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma");
  if (!strcmp(mode, "avx512")) return __builtin_cpu_supports("avx512f");
  return 0;
}

int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "probe")) {
    printf("scalar%s%s\n", has("avx2") ? " avx2" : "", has("avx512") ? " avx512" : "");
    return 0;
  }
  if (argc != 3 || !has(argv[1])) return 2;
  int fd = open(argv[2], O_WRONLY | O_CREAT, 0600);
  if (fd < 0) return 3;
  if (!strcmp(argv[1], "scalar")) run_scalar(fd);
  else if (!strcmp(argv[1], "avx2")) run_avx2(fd);
  else run_avx512(fd);
  close(fd);
  return 4;
}
#else
int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "probe")) { printf("\n"); return 0; }
  return 2;
}
#endif
