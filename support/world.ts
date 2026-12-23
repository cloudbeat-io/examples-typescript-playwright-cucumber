import {
  setWorldConstructor,
  World,
  Before,
  After,
  AfterStep,
  Status,
  setDefaultTimeout
} from '@cucumber/cucumber';
import { Browser, BrowserContext, Page, chromium } from 'playwright';
import { cb, wrapPlaywrightPage } from '@cloudbeat/cucumber';
import * as path from 'path';

setDefaultTimeout(30 * 1000);

const tracesDir = 'reports/traces';
const videosDir = 'reports/videos';

export class CbWorld extends World {
  browser!: Browser;
  context!: BrowserContext;
  page!: Page;
  secondPage?: Page;
}

setWorldConstructor(CbWorld);

Before(async function (this: CbWorld) {
  cb.setWorld(this);

  // PW_TEST_CONNECT_WS_ENDPOINT+CB_AGENT is set by CloudBeat when running in a containerized environment
  // where browsers are provided by a remote Playwright server.
  // Therefore we connect to the remote server when the variables are present, and fall back to a
  // local launch for regular usage.
  this.browser = process.env.PW_TEST_CONNECT_WS_ENDPOINT && process.env.CB_AGENT
    ? await chromium.connect(process.env.PW_TEST_CONNECT_WS_ENDPOINT)
    : await chromium.launch();

  this.context = await this.browser.newContext({
    recordVideo: { dir: videosDir },
  });

  await this.context.tracing.start({ screenshots: true, snapshots: true });

  const rawPage = await this.context.newPage();
  this.page = wrapPlaywrightPage(rawPage, this) as Page;
});

AfterStep(async function (this: CbWorld, { result }) {
  if (result && result.status !== Status.PASSED) {
    try {
      this.attach(await this.page.screenshot(), 'image/png');
    } catch (e: any) {
      console.error('Failed to take page screenshot for failed step: ' + e.message);
    }
  }
});

After(async function (this: CbWorld, { pickle, result }) {
  const failed = result && result.status !== Status.PASSED;
  const name = pickle.name.replace(/\W/g, '-');
  // capture every page opened in the context (e.g. additional tabs) before it's closed,
  // since recordVideo produces one video per page, not just for this.page
  const pages = this.context?.pages() ?? [];

  // the trace is saved only for a failed scenario; without a path it is discarded
  try {
    const timePart = new Date().toISOString().split('.')[0].replace(/:/g, '_');
    const tracePath = failed ? path.resolve(tracesDir, `${name}-${timePart}-trace.zip`) : undefined;
    await this.context?.tracing.stop({ path: tracePath });
    if (tracePath) {
      cb.addAttachment('trace', tracePath);
    }
  } catch (e: any) {
    console.error('Failed to stop tracing: ' + e.message);
  }

  await this.context?.close();

  // attach videos. this should be done after the page/context is closed so each video is properly finalized
  if (failed) {
    for (const [index, page] of pages.entries()) {
      const video = page.video();
      if (!video) {
        continue;
      }
      try {
        const suffix = pages.length > 1 ? `-tab${index + 1}` : '';
        const videoPath = path.resolve(videosDir, `${name}${suffix}.webm`);
        await video.saveAs(videoPath);
        cb.addAttachment('video', videoPath);
      } catch (e: any) {
        console.error(`Failed to retreive video for tab ${index + 1}: ` + e.message);
      }
    }
  }

  await this.browser?.close();
});
