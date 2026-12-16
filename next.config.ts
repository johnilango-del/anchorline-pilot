import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["imapflow", "nodemailer", "mailparser"],
  turbopack: { root: __dirname },
};
export default config;
