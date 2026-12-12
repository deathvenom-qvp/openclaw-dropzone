/** Most files accepted in one folder upload or drop. Checked in the browser and the Gateway. */
export const DEFAULT_MAX_FILES = 10_000;
export const tooManyFiles = (count: number, max: number) =>
  `The folder has ${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}, over the ${max.toLocaleString("en-US")} limit. Zip it and use Upload large file instead.`;
