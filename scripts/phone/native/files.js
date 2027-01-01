const gone = () => {
  throw new Error("no files here");
};
const join = (a) => a.map((x) => (typeof x === "string" ? x : x.uri)).join("/");
export class File {
  uri;
  exists = false;
  size = 0;
  constructor(...a) {
    this.uri = join(a);
  }
  get name() {
    return this.uri.split("/").pop() ?? "";
  }
  get extension() {
    return this.name.replace(/^[^.]*/, "");
  }
  create() {}
  write() {}
  delete() {}
  text = async () => gone();
  textSync = gone;
  bytes = async () => gone();
  base64 = async () => gone();
  copy() {}
  move() {}
  info() {
    return { exists: false };
  }
}
export class Directory {
  uri;
  exists = false;
  constructor(...a) {
    this.uri = join(a);
  }
  create() {}
  delete() {}
  list() {
    return [];
  }
}
export const Paths = {
  cache: new Directory("file:///cache"),
  document: new Directory("file:///documents"),
  availableDiskSpace: 1e11,
  totalDiskSpace: 1e12,
  basename: (p) => p.split("/").pop(),
  extname: (p) => p.replace(/^.*(?=\.)/, ""),
  join: (...a) => a.join("/"),
};
export const cacheDirectory = "file:///cache/",
  documentDirectory = "file:///documents/",
  getInfoAsync = async () => ({ exists: false }),
  readAsStringAsync = async () => gone(),
  deleteAsync = async () => {},
  makeDirectoryAsync = async () => {},
  writeAsStringAsync = async () => {};
export const EncodingType = {},
  UploadType = {},
  FileMode = {};
