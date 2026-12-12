// Sizes shown to people: KB below 1 MB, MB below 1 GB, then GB.
export const byteSize = (b: number) =>
    b < 1048576
        ? `${Math.round(b / 1024)} KB`
        : b < 1073741824
          ? `${(b / 1048576).toFixed(1)} MB`
          : `${(b / 1073741824).toFixed(2)} GB`;
