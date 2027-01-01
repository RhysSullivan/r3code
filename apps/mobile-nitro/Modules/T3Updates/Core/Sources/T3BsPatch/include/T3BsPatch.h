#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/// The size of the file that a BSDIFF40 patch makes, or -1 if this is not such a patch.
int64_t t3_bspatch_size(const uint8_t *patch, size_t patchSize);

/// Applies a BSDIFF40 patch. `target` holds exactly `t3_bspatch_size()` bytes. Returns 0 if it succeeded.
/// The caller still compares the result with the signed hash.
int t3_bspatch(const uint8_t *source, size_t sourceSize, const uint8_t *patch, size_t patchSize, uint8_t *target,
               size_t targetSize);

#ifdef __cplusplus
}
#endif
