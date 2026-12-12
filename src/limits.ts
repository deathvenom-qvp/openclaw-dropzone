/** Most files accepted in one folder upload. Checked in the browser and the Gateway. */
export const MAX_FILES = 10_000;
export const tooManyFiles = (count: number) =>
  `The folder has ${count.toLocaleString("en-US")} files, over the ${MAX_FILES.toLocaleString("en-US")} limit. Zip it and use Upload large file instead.`;
