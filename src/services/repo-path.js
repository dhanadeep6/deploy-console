/**
 * v2.2.1 - Repository location of an application on a server.
 *  - Full path   (D:\Applications\SampleApp\SampleApp_Prod) -> used exactly as entered
 *  - Folder name (SampleApp_Prod)                              -> <server git root>\SampleApp_Prod
 */
const ABS = /^[A-Za-z]:\\/;

export const isAbsRepo = (f) => ABS.test(String(f || "").trim());

export function validRepoFolder(f) {
  f = String(f || "").trim();
  if (!f || f.length > 200 || f.includes("..") || /["<>|?*\r\n\t]/.test(f)) return false;
  if (ABS.test(f)) return !f.slice(2).includes(":");
  return !/[\\/:]/.test(f);
}

export function repoPathOn(server, folder) {
  const f = String(folder || "").trim().replace(/\//g, "\\").replace(/\\+$/, "");
  if (ABS.test(f)) return f;
  return `${String(server.GitRoot || "D:\\git repos").replace(/[\\/]+$/, "")}\\${f}`;
}
