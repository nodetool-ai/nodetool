// node:os for the migrate-only bundle: the host name in the migration lock row.
export const hostname = () => globalThis.__host.migrate.hostname();
export default { hostname };
