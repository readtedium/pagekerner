// Generates test/fixtures/colorcms-lcms.json: Little-CMS ground truth for
// sRGB<->JapanColor2011Coated (perceptual, NOOPTIMIZE, 8-bit in/out).
// Build (lcms checked out at ./lcms):
//   gcc -O2 -I lcms/include -I lcms/src tools/lcms-fixtures.c lcms/src/*.c -lm -o lcms-fixtures
// Run from the repo root: ./lcms-fixtures > test/fixtures/colorcms-lcms.json
#include <stdio.h>
#include <stdlib.h>
#include "lcms2.h"

static unsigned s = 12345;
static unsigned rnd(void) { s = s * 1664525u + 1013904223u; return s >> 24; }

int main(void) {
  cmsHPROFILE jc = cmsOpenProfileFromFile("vendor/icc/jc2011coated.icc", "r");
  cmsHPROFILE srgb = cmsOpenProfileFromFile("vendor/icc/srgb-v4.icc", "r");
  if (!jc || !srgb) { fprintf(stderr, "cannot open profiles\n"); return 1; }
  cmsUInt32Number fl = cmsFLAGS_NOOPTIMIZE;
  cmsHTRANSFORM c2r = cmsCreateTransform(jc, TYPE_CMYK_8, srgb, TYPE_RGB_8, INTENT_PERCEPTUAL, fl);
  cmsHTRANSFORM r2c = cmsCreateTransform(srgb, TYPE_RGB_8, jc, TYPE_CMYK_8, INTENT_PERCEPTUAL, fl);
  if (!c2r || !r2c) { fprintf(stderr, "transform failed\n"); return 1; }
  const int corners[][4] = {{0,0,0,0},{255,0,0,0},{0,255,0,0},{0,0,255,0},{255,255,0,0},
    {255,0,255,0},{0,255,255,0},{0,0,0,255},{76,44,0,57},{0,168,240,61}};
  const int ncorner = 10, nrand = 150;
  printf("{\n  \"note\": \"lcms perceptual NOOPTIMIZE 8-bit; cmyk and rgb are 0-255 bytes\",\n");
  printf("  \"cmykToRgb\": [\n");
  for (int i = 0; i < ncorner + nrand; i++) {
    unsigned char in[4], out[3];
    for (int k = 0; k < 4; k++) in[k] = i < ncorner ? corners[i][k] : rnd();
    cmsDoTransform(c2r, in, out, 1);
    printf("    [[%u,%u,%u,%u],[%u,%u,%u]]%s\n", in[0], in[1], in[2], in[3], out[0], out[1], out[2],
           i == ncorner + nrand - 1 ? "" : ",");
  }
  printf("  ],\n  \"rgbToCmyk\": [\n");
  const int rc[][3] = {{255,255,255},{0,163,240},{0,0,255},{20,7,0},{0,255,0},{255,0,0},{31,72,115},{128,128,128}};
  int nrc = 8;
  for (int i = 0; i < nrc + nrand; i++) {
    unsigned char in[3], out[4];
    for (int k = 0; k < 3; k++) in[k] = i < nrc ? rc[i][k] : rnd();
    cmsDoTransform(r2c, in, out, 1);
    printf("    [[%u,%u,%u],[%u,%u,%u,%u]]%s\n", in[0], in[1], in[2], out[0], out[1], out[2], out[3],
           i == nrc + nrand - 1 ? "" : ",");
  }
  printf("  ]\n}\n");
  return 0;
}
