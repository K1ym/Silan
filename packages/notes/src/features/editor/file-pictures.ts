export function unavailableFile(): Error {
  return new Error("File storage is unavailable in Notes.");
}
