// node:fs for the reads module, which has no folders need. The models import
// mkdirSync for initDb, which the read guest never calls.
const refuse = () => {
  throw Object.assign(new Error("the reads module has no file access"), { code: "NotGranted" });
};
export const mkdirSync = refuse;
export default { mkdirSync };
