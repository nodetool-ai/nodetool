// The PostgreSQL driver and schema, which a local read never opens.
const refuse = () => {
  throw new Error("the reads module opens SQLite only");
};
export const drizzle = refuse;
export default refuse;
