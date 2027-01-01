#include "T3BsPatch.h"

#include <bzlib.h>
#include <string.h>

// The layout of bsdiff 4.3: a header of 32 bytes, then three bzip2 streams with control numbers,
// differences to add to the old file, and bytes that are new.
enum { HEADER = 32 };

static int64_t number(const uint8_t *bytes) {
  uint64_t value = bytes[7] & 0x7F;
  for (int i = 6; i >= 0; i--) value = value << 8 | bytes[i];
  return bytes[7] & 0x80 ? -(int64_t)value : (int64_t)value;
}

static int open_stream(bz_stream *stream, const uint8_t *data, size_t size) {
  memset(stream, 0, sizeof(*stream));
  if (size > UINT32_MAX) return -1;
  stream->next_in = (char *)data;
  stream->avail_in = (unsigned int)size;
  return BZ2_bzDecompressInit(stream, 0, 0) == BZ_OK ? 0 : -1;
}

static int read_stream(bz_stream *stream, uint8_t *into, size_t size) {
  while (size > 0) {
    const unsigned int step = size > (1u << 30) ? (1u << 30) : (unsigned int)size;
    stream->next_out = (char *)into;
    stream->avail_out = step;
    const int result = BZ2_bzDecompress(stream);
    const unsigned int made = step - stream->avail_out;
    into += made;
    size -= made;
    if (result == BZ_STREAM_END) return size == 0 ? 0 : -1;
    if (result != BZ_OK || (made == 0 && stream->avail_in == 0)) return -1;
  }
  return 0;
}

int64_t t3_bspatch_size(const uint8_t *patch, size_t patchSize) {
  if (patchSize < HEADER || memcmp(patch, "BSDIFF40", 8) != 0) return -1;
  const int64_t control = number(patch + 8), difference = number(patch + 16), size = number(patch + 24);
  const int64_t rest = (int64_t)(patchSize - HEADER);
  if (control < 0 || difference < 0 || size < 0 || control > rest || difference > rest - control) return -1;
  return size;
}

int t3_bspatch(const uint8_t *source, size_t sourceSize, const uint8_t *patch, size_t patchSize, uint8_t *target,
               size_t targetSize) {
  if (sourceSize > INT64_MAX / 4 || targetSize > INT64_MAX / 4) return -1;
  if (t3_bspatch_size(patch, patchSize) != (int64_t)targetSize) return -1;
  const size_t controlSize = (size_t)number(patch + 8), differenceSize = (size_t)number(patch + 16);
  const uint8_t *body = patch + HEADER;
  bz_stream control, difference, extra;
  if (open_stream(&control, body, controlSize) != 0) return -1;
  if (open_stream(&difference, body + controlSize, differenceSize) != 0) {
    BZ2_bzDecompressEnd(&control);
    return -1;
  }
  if (open_stream(&extra, body + controlSize + differenceSize,
                  patchSize - HEADER - controlSize - differenceSize) != 0) {
    BZ2_bzDecompressEnd(&control);
    BZ2_bzDecompressEnd(&difference);
    return -1;
  }

  int result = -1;
  const int64_t limit = INT64_MAX / 4;
  int64_t from = 0;
  size_t made = 0, moves = 0;
  while (made < targetSize) {
    uint8_t numbers[24];
    if (read_stream(&control, numbers, sizeof(numbers)) != 0) goto done;
    const int64_t add = number(numbers), copy = number(numbers + 8), skip = number(numbers + 16);
    const size_t left = targetSize - made;
    if (add < 0 || copy < 0 || (uint64_t)add > left || (uint64_t)copy > left - (size_t)add) goto done;
    // bsdiff writes steps that only move in the old file. The control stream ends, so they do too.
    if (add == 0 && copy == 0 && ++moves > targetSize) goto done;
    if (skip > limit || skip < -limit) goto done;
    if (read_stream(&difference, target + made, (size_t)add) != 0) goto done;
    for (int64_t i = 0; i < add; i++) {
      const int64_t at = from + i;
      if (at >= 0 && (uint64_t)at < sourceSize) target[made + (size_t)i] += source[at];
    }
    made += (size_t)add;
    if (read_stream(&extra, target + made, (size_t)copy) != 0) goto done;
    made += (size_t)copy;
    from += add + skip;
    if (from > limit || from < -limit) goto done;
  }
  result = 0;
done:
  BZ2_bzDecompressEnd(&control);
  BZ2_bzDecompressEnd(&difference);
  BZ2_bzDecompressEnd(&extra);
  return result;
}
