import { config } from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, "../..");

const baseEnvPath = path.join(serverRoot, ".env");
if (fs.existsSync(baseEnvPath)) {
  config({ path: baseEnvPath });
}

const currentEnv = (process.env.NODE_ENV || "development").trim();
if (currentEnv === "production" || currentEnv === "test") {
  const modeEnvPath = path.join(serverRoot, `.env.${currentEnv}`);
  if (fs.existsSync(modeEnvPath)) {
    config({ path: modeEnvPath, override: true });
  }
}

export default process.env;
