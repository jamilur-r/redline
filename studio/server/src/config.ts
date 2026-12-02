import path from "node:path";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(3101),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  SETTINGS_SECRET: z.string().min(1, "SETTINGS_SECRET is required"),
  MEDIA_DIR: z.string().default(path.resolve(process.cwd(), "..", "media")),
  VOICE_URL: z.string().url().default("http://127.0.0.1:8000"),
  VOICE_DATA_PREFIX: z.string().default("/data"),
  COMFY_URL: z.string().url().default("http://host.docker.internal:8188"),
  FILL_IMAGE_BUDGET: z.coerce
    .number()
    .int()
    .catch(2)
    .default(2)
    .transform((value) => Math.min(24, Math.max(0, value))),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error(
    "Invalid environment:\n" +
      parsed.error.issues
        .map((issue) => `- ${issue.path.join(".")}: ${issue.message}`)
        .join("\n"),
  );
  process.exit(1);
}

export const config = parsed.data;
