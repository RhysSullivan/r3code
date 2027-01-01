export const NitroModules = {
  hasHybridObject: () => false,
  createHybridObject: () => null,
  box: (x) => ({ unbox: () => x }),
};
