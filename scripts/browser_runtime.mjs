// Optional UI checks: install Playwright locally or set CMO_PLAYWRIGHT_MODULE.
import {createRequire} from 'node:module';
const require=createRequire(new URL('../deploy/cloudflare/package.json',import.meta.url));
const playwright=process.env.CMO_PLAYWRIGHT_MODULE?await import(process.env.CMO_PLAYWRIGHT_MODULE):require('playwright');
export const chromium=playwright.chromium;
export const browserOptions={headless:true,...(process.env.CMO_CHROME_PATH?{executablePath:process.env.CMO_CHROME_PATH}:{}),args:['--disable-gpu']};
