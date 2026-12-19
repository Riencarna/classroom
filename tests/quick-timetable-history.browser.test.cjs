// Requires Playwright and Chrome. Serve only local files in an isolated browser.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

async function openClassroom(t) {
  const root = path.resolve(__dirname, '..');
  const version = (await fs.readFile(path.join(root, 'script.js'), 'utf8')).match(/const APP_VERSION = '([^']+)'/)[1];
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.resolve(root, '.' + url.pathname);
    if (url.hostname !== 'classroom.test' || !file.startsWith(root + path.sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.clock.setFixedTime(new Date('2026-11-02T09:10:00'));
  await page.addInitScript(version => {
    localStorage.setItem('classroom_lastSeenVersion', version);
    if (localStorage.getItem('classroomTimetable')) return;
    const slot = { label: '1교시', start: '09:00', end: '09:40', type: 'in-class', days: [1], subjects: { 1: '국어' } };
    localStorage.setItem('classroomTimetable', JSON.stringify([slot]));
    localStorage.setItem('classroomSettings', JSON.stringify({ timetableMode: true, morningSlotMigrated: true }));
    localStorage.setItem('classroomViewData', JSON.stringify({
      academicEvents: [
        { date: '2026-10-30', title: '오늘 시간표 변경', quickOnly: true, timetableOverride: true, timetable: [] },
        // A manually saved event can have the same title and its own timetable override.
        { date: '2026-11-03', title: '오늘 시간표 변경', notice: '체험학습', timetableOverride: true, timetable: [{ ...slot, subject: '과학' }] },
      ],
      ddays: [{ id: 'trip', date: '2026-11-03', title: '체험학습' }],
    }));
  }, version);
  await page.goto('http://classroom.test/index.html');
  return page;
}

async function deleteHistory(page, accept) {
  let message;
  page.once('dialog', async dialog => {
    message = dialog.message();
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  await page.getByRole('button', { name: '오늘 시간표 변경 내역 전체 삭제' }).click();
  return message;
}

test('bulk deletion confirms the count, clears selected quick changes and restores today immediately', async t => {
  const page = await openClassroom(t);
  await page.locator('#todayTimetableBtn').click();
  await page.locator('.quick-tt-subject-input').fill('수학');
  await page.locator('button[onclick="openTodayTimetableInSettings()"]').click();
  assert.equal(await page.locator('#eventDateInput').inputValue(), '2026-11-02');
  assert.equal(await page.locator('#quickHistoryCount').textContent(), '2건');
  assert.match(await page.locator('#timetableDisplay').textContent(), /수학/);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('classroomViewData')));
  const base = await page.evaluate(() => localStorage.getItem('classroomTimetable'));
  const before = await saved();
  const message = await deleteHistory(page, false);
  assert.match(message, /2건/);
  assert.match(message, /오늘은 다시 기본 시간표/);
  assert.deepEqual(await saved(), before);
  assert.equal(await page.locator('.event-item').count(), 3);

  await deleteHistory(page, true);
  assert.equal(await page.locator('#quickHistoryActions').isHidden(), true);
  assert.equal(await page.locator('#eventDateInput').inputValue(), '');
  assert.equal(await page.locator('#specialTtList .tt-row').count(), 0);
  assert.equal(await page.locator('#todayTimetableBtn').textContent(), '오늘 시간표');
  assert.match(await page.locator('#timetableDisplay').textContent(), /국어/);
  assert.match(await page.locator('#periodAlert').textContent(), /국어/);
  assert.equal((await saved()).selectedAcademicEventDate, '');
  await page.reload();
  assert.deepEqual((await saved()).academicEvents, before.academicEvents.filter(event => !event.quickOnly));
  assert.deepEqual((await saved()).ddays, before.ddays);
  assert.equal(await page.evaluate(() => localStorage.getItem('classroomTimetable')), base);
  await page.locator('.settings-btn').click();
  assert.equal(await page.locator('#quickHistoryActions').isHidden(), true);
  assert.equal(await page.locator('.event-item').count(), 1);
});

test('deleting earlier changes preserves the selected manual event and unsaved form text', async t => {
  const page = await openClassroom(t);
  await page.locator('.settings-btn').click();
  await page.locator('.event-item').filter({ hasText: '체험학습' }).getByText('편집').click();
  await page.locator('#eventNoticeInput').fill('준비물 안내 작성 중');
  const message = await deleteHistory(page, true);
  assert.match(message, /1건/);
  assert.doesNotMatch(message, /오늘은 다시 기본 시간표/);
  assert.equal(await page.locator('#eventNoticeInput').inputValue(), '준비물 안내 작성 중');
  assert.equal(await page.locator('.event-item.active .event-item-date').textContent(), '2026-11-03');
  assert.equal(await page.locator('#specialTtList .subject-grid-input').first().inputValue(), '과학');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.classroomViewData).selectedAcademicEventDate), '2026-11-03');
});
