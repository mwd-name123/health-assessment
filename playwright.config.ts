import 'dotenv/config';
import { defineConfig } from '@playwright/test';

const deploymentUrl = process.env.DEPLOYMENT_BASE_URL?.trim() || undefined;
const baseURL = deploymentUrl ?? 'http://127.0.0.1:3101';
if (deploymentUrl && new URL(deploymentUrl).protocol !== 'https:') {
  throw new Error('DEPLOYMENT_BASE_URL must use HTTPS.');
}

function databaseAddress(value: string) {
  const url = new URL(value);
  return `${url.hostname}:${url.port || '5432'}${decodeURIComponent(url.pathname)}`;
}

function localWebServer() {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) throw new Error('Set TEST_DATABASE_URL to a dedicated PostgreSQL test database.');

  if (process.env.DATABASE_URL && databaseAddress(testDatabaseUrl) === databaseAddress(process.env.DATABASE_URL)) {
    throw new Error('TEST_DATABASE_URL and DATABASE_URL must point to different databases.');
  }

  return {
    command: 'npm run db:migrate && npm run dev -- --hostname 127.0.0.1 --port 3101',
    url: baseURL,
    env: {
      DATABASE_URL: testDatabaseUrl,
      ASSESSMENT_NEXT_DIST_DIR: '.local/next-test',
      SESSION_COOKIE_SECURE: 'false',
    },
    timeout: 120_000,
  };
}

export default defineConfig({
  testDir: './tests',
  testMatch: deploymentUrl ? '**/session-resume.spec.ts' : undefined,
  use: { baseURL },
  webServer: deploymentUrl ? undefined : localWebServer(),
});
