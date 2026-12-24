import { bindings, defineConfig, triggers } from "cf/config";
import { loadLocalDeployConfig } from "./scripts/deploy-config.mjs";

const localCfg = loadLocalDeployConfig();
const workerName = localCfg.workerName?.trim() || "draftdrop";
const d1Name = localCfg.d1Name?.trim() || "draftdrop-db";
const d1Id = localCfg.d1Id?.trim() || undefined;
const r2BucketName = localCfg.r2BucketName?.trim() || "draftdrop-media";
const domains = Array.isArray(localCfg.domains)
  ? localCfg.domains.map((d) => String(d).trim()).filter(Boolean)
  : [];
const authorEmail = localCfg.authorEmail?.trim() || "";
const senderEmail = localCfg.senderEmail?.trim() || "";
const appOrigin = localCfg.appOrigin?.trim() || "";
const mediaCdnOrigin = localCfg.mediaCdnOrigin?.trim() || "";
const enableEmail = Boolean(authorEmail && senderEmail);

export default defineConfig({
  ...(localCfg.accountId?.trim() ? { accountId: localCfg.accountId.trim() } : {}),
  worker: {
    name: workerName,
    compatibilityDate: "2026-12-23",
    entrypoint: "./worker/index.ts",
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/media/*", "/cdn-media/*", "/robots.txt"],
    },
    ...(domains.length > 0 ? { domains } : {}),
    triggers: [triggers.scheduled({ schedule: "0 3 * * *" })],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    env: {
      DB: bindings.d1({
        name: d1Name,
        ...(d1Id ? { id: d1Id } : {}),
      }),
      MEDIA: bindings.r2({
        name: r2BucketName,
      }),
      ASSETS: bindings.assets(),
      MASTER_API_KEY: bindings.secret(),
      SESSION_SECRET: bindings.secret(),
      ...(enableEmail
        ? {
            EMAIL: bindings.sendEmail({
              allowedDestinationAddresses: [authorEmail],
            }),
            AUTHOR_EMAIL: bindings.text(authorEmail),
            SENDER_EMAIL: bindings.text(senderEmail),
          }
        : {}),
      ...(appOrigin ? { APP_ORIGIN: bindings.text(appOrigin) } : {}),
      ...(mediaCdnOrigin ? { MEDIA_CDN_ORIGIN: bindings.text(mediaCdnOrigin) } : {}),
    },
  },
});
