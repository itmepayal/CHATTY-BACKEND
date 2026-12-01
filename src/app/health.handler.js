import mongoose from "mongoose";

export const healthCheckHandler = async (_req, res) => {
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return res
        .status(503)
        .json({ status: "unhealthy", timestamp: new Date().toISOString() });
    }
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 2000),
      ),
    ]);
    return res
      .status(200)
      .json({ status: "ok", timestamp: new Date().toISOString() });
  } catch {
    return res
      .status(503)
      .json({ status: "unhealthy", timestamp: new Date().toISOString() });
  }
};
