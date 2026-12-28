export const logger = {
  info(message) {
    process.stdout.write(`${message}\n`);
  },
  warn(message) {
    process.stderr.write(`[WARN] ${message}\n`);
  },
  error(message) {
    process.stderr.write(`[ERROR] ${message}\n`);
  },
};
