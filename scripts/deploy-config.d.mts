export interface LocalDeployConfig {
  accountId?: string;
  workerName?: string;
  d1Name?: string;
  d1Id?: string;
  r2BucketName?: string;
  domains?: string[];
  authorEmail?: string;
  senderEmail?: string;
  appOrigin?: string;
  mediaCdnOrigin?: string;
}

export function resolveDeployConfigPath(explicitPath?: string): string;
export function loadLocalDeployConfig(explicitPath?: string): LocalDeployConfig;
export function writeLocalDeployConfig(
  config: LocalDeployConfig,
  explicitPath?: string,
): { configPath: string; config: LocalDeployConfig };
