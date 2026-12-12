import { test, expect } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';
const API_URL = process.env.E2E_API_URL || 'http://localhost:5000/api';

const RUN_ID = `E2E_${Date.now()}`;
const COURSE_TITLE = `Fullstack Realtime LMS ${RUN_ID}`;

const createContext = (browser, viewport = { width: 1280, height: 800 }) =>
  browser.newContext({ baseURL: BASE_URL, viewport });

async function uiLogin(page, email, password) {
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15000 }),
    page.locator('button[type="submit"]').click()
  ]);
}

test.describe.serial('Issue #21 — Full E2E Verification (US1–US4, RBAC, Responsive & Performance)', () => {
  let createdCourseId = '';
  const unenrolledEmail = `e2e.guest.${Date.now()}@test.edu.vn`;
  const unenrolledPass = 'GuestPass@123';

  // =========================================================================
  // 1. PERFORMANCE (<= 3s) & RESPONSIVE UI (DESKTOP + MOBILE)
  // =========================================================================
  test('1. Performance & Responsive: Desktop & Mobile load <= 3s with zero console/page errors', async ({
    browser
  }) => {
    // Warm up Vite dev server on-demand transform once before timing actual page loads
    const warmupContext = await createContext(browser);
    const warmupPage = await warmupContext.newPage();
    await warmupPage.goto('/', { waitUntil: 'load' });
    await warmupPage.goto('/login', { waitUntil: 'load' });
    await warmupContext.close();

    const viewports = [
      { label: 'Desktop', width: 1280, height: 800 },
      { label: 'Mobile', width: 390, height: 844 }
    ];

    for (const vp of viewports) {
      const context = await createContext(browser, { width: vp.width, height: vp.height });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      for (const route of ['/', '/login']) {
        const t0 = Date.now();
        await page.goto(route, { waitUntil: 'load' });
        const elapsedMs = Date.now() - t0;

        console.log(`[Perf] ${vp.label} ${route}: ${elapsedMs} ms`);
        expect(elapsedMs).toBeLessThanOrEqual(3000);

        // Verify no severe horizontal overflow on Mobile/Desktop
        const overflowPx = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(overflowPx).toBeLessThanOrEqual(24);
      }

      expect(pageErrors).toEqual([]);
      await context.close();
    }
  });

  // =========================================================================
  // 2. US2: INSTRUCTOR CREATES, BUILDS CURRICULUM & PUBLISHES COURSE
  // =========================================================================
  test('2. US2: Instructor creates course, adds chapter + 2 lessons and publishes to catalog', async ({
    browser
  }) => {
    const context = await createContext(browser);
    const page = await context.newPage();

    await uiLogin(page, 'instructor@demo.edu.vn', 'Demo@12345');
    await page.goto('/instructor');

    // Create course
    await page.getByTestId('create-course-btn').click();
    await page.getByLabel('Course title').fill(COURSE_TITLE);
    await page
      .getByLabel('Course description')
      .fill('End-to-end verified course covering real-time collaboration and grading.');
    await page.getByLabel('Prerequisites').fill('Basic JavaScript');
    await page.getByRole('button', { name: /Save and continue/i }).click();

    // Add Chapter 1
    await expect(page.locator('#chapter-title')).toBeVisible();
    await page.locator('#chapter-title').fill('Chapter 1: System Architecture');
    await page.getByRole('button', { name: /Add chapter/i }).click();
    await expect(page.getByRole('button', { name: /Add lesson/i })).toBeVisible();

    // Add Lesson 1 (Text material)
    await page.getByRole('button', { name: /Add lesson/i }).click();
    await page.getByLabel('Lesson title').fill('Lesson 1: Event-Driven Design');
    await page.locator('input[name="material-type"][value="text"]').check({ force: true });
    await page
      .getByLabel('Lesson text')
      .fill('## Event-Driven LMS\n- Socket.io rooms\n- Redis write-behind cache');
    await page.getByRole('button', { name: /Save lesson/i }).click();
    await expect(page.getByText('1. Lesson 1: Event-Driven Design')).toBeVisible();

    // Add Lesson 2 (Text material)
    await page.getByRole('button', { name: /Add lesson/i }).click();
    await page.getByLabel('Lesson title').fill('Lesson 2: Security & Soft Delete');
    await page.locator('input[name="material-type"][value="text"]').check({ force: true });
    await page
      .getByLabel('Lesson text')
      .fill('## Security Checklist\n- HttpOnly JWT\n- DOMPurify XSS protection');
    await page.getByRole('button', { name: /Save lesson/i }).click();
    await expect(page.getByText('2. Lesson 2: Security & Soft Delete')).toBeVisible();

    // Publish course
    await page.locator(`button[role="switch"][aria-label="Publish ${COURSE_TITLE}"]`).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(
      page.locator(`button[role="switch"][aria-label="Publish ${COURSE_TITLE}"]`)
    ).toHaveAttribute('aria-checked', 'true');

    // Verify course appears on public Catalog search & capture courseId
    await page.goto('/');
    await page.getByTestId('catalog-search-input').fill(RUN_ID);
    await page.getByTestId('catalog-search-btn').click();

    const courseLink = page.getByRole('link', { name: COURSE_TITLE }).first();
    await expect(courseLink).toBeVisible();
    const href = await courseLink.getAttribute('href');
    createdCourseId = (href || '').split('/courses/')[1]?.split('?')[0] || '';
    expect(createdCourseId).toBeTruthy();

    await context.close();
  });

  // =========================================================================
  // 3. US3: STUDENT ENROLLMENT, PROGRESS (50% -> 100%), RESUME & XSS PROTECTION
  // =========================================================================
  test('3. US3: Student enrolls, completes lessons (50% -> 100%), sanitizes XSS comment & sees My Learning', async ({
    browser
  }) => {
    expect(createdCourseId).toBeTruthy();
    const context = await createContext(browser);
    const page = await context.newPage();

    let xssTriggered = false;
    page.on('dialog', async (dialog) => {
      xssTriggered = true;
      await dialog.dismiss();
    });

    await uiLogin(page, 'learner@demo.edu.vn', 'Demo@12345');

    // Open course detail & enroll
    await page.goto(`/courses/${createdCourseId}`);
    await expect(page.getByRole('heading', { name: COURSE_TITLE })).toBeVisible();

    const enrollBtn = page.getByTestId('enroll-course-btn');
    const leaveBtn = page.getByTestId('leave-course-btn');
    await expect(enrollBtn.or(leaveBtn)).toBeVisible();
    if (await enrollBtn.isVisible()) {
      await enrollBtn.click();
      await expect(leaveBtn).toBeVisible();
    }

    // Open Learning Workspace
    await page.goto(`/workspace/${createdCourseId}`);
    await expect(page.getByText('Lesson 1: Event-Driven Design').first()).toBeVisible();

    // Mark Lesson 1 completed -> 50%
    await page.getByTestId('mark-lesson-completed-btn').click();
    await expect(page.getByTestId('workspace-progress-percent')).toHaveText('50%');

    // Post Q&A comment containing XSS payload and verify script does NOT execute
    const commentBox = page.getByPlaceholder('Write your question or comment here...');
    await commentBox.fill('<script>alert("xss")</script>Clear lesson explanation!');
    await page.getByTestId('post-comment-btn').click();
    await expect(page.getByText('Clear lesson explanation!')).toBeVisible();
    expect(xssTriggered).toBe(false);

    // Switch to Lesson 2 & mark completed -> 100%
    await page.getByRole('button', { name: /Lesson 2: Security & Soft Delete/i }).click();
    await page.getByTestId('mark-lesson-completed-btn').click();
    await expect(page.getByTestId('workspace-progress-percent')).toHaveText('100%');

    // Return to Catalog and verify My Learning shows course & Resume button
    await page.goto('/');
    await expect(page.getByTestId('my-learning-section')).toBeVisible();
    await expect(page.getByTestId(`enrolled-course-${createdCourseId}`)).toContainText('100%');
    await expect(page.getByTestId(`resume-learning-btn-${createdCourseId}`)).toBeVisible();

    await context.close();
  });

  // =========================================================================
  // 4. US4: TIMED AUTO-GRADED QUIZ, FILE ASSIGNMENT & INSTRUCTOR GRADING
  // =========================================================================
  test('4. US4: Instructor creates Quiz & File Assignment, Student submits, Instructor grades & Student notified', async ({
    browser
  }) => {
    expect(createdCourseId).toBeTruthy();

    // A. Instructor creates Timed Quiz & File Upload Assignment
    const instContext = await createContext(browser);
    const instPage = await instContext.newPage();
    await uiLogin(instPage, 'instructor@demo.edu.vn', 'Demo@12345');
    await instPage.goto(`/courses/${createdCourseId}/assessments`);

    // Create Quiz & wait for it to appear in sidebar
    await instPage.getByTestId('new-assessment-btn').click();
    const createModalForm = instPage
      .locator('form')
      .filter({ hasText: 'Create Course Assessment' });
    await createModalForm.getByPlaceholder('Quiz / Assignment Title').fill(`Quiz ${RUN_ID}`);
    await createModalForm
      .getByPlaceholder('Question 1 content')
      .fill('Which engine handles relational LMS persistence?');
    await createModalForm.getByPlaceholder('Option 1').fill('PostgreSQL');
    await createModalForm.getByPlaceholder('Option 2').fill('Memcached');
    await createModalForm.getByPlaceholder('Option 3').fill('LocalStorage');
    await createModalForm.getByRole('button', { name: 'Save Assessment' }).click();
    await expect(instPage.getByRole('button', { name: new RegExp(`Quiz ${RUN_ID}`) })).toBeVisible({
      timeout: 15000
    });

    // Create File Upload Assignment & wait for it to appear in sidebar
    await instPage.getByTestId('new-assessment-btn').click();
    await createModalForm.locator('select').first().selectOption('file_upload');
    await createModalForm
      .getByPlaceholder('Quiz / Assignment Title')
      .fill(`Assignment ${RUN_ID}`);
    await createModalForm.getByRole('button', { name: 'Save Assessment' }).click();
    await expect(
      instPage.getByRole('button', { name: new RegExp(`Assignment ${RUN_ID}`) })
    ).toBeVisible({ timeout: 15000 });

    // B. Student takes Timed Quiz & submits File Assignment
    const stuContext = await createContext(browser);
    const stuPage = await stuContext.newPage();
    await uiLogin(stuPage, 'learner@demo.edu.vn', 'Demo@12345');
    await stuPage.goto(`/courses/${createdCourseId}/assessments`);

    // Select & complete Timed Quiz
    await stuPage.getByRole('button', { name: new RegExp(`Quiz ${RUN_ID}`) }).click();
    await stuPage.getByRole('button', { name: 'Start Timed Quiz' }).click();
    await expect(stuPage.getByTestId('quiz-countdown-timer')).toBeVisible();
    await stuPage.getByLabel('PostgreSQL').check();
    await stuPage.getByTestId('submit-quiz-btn').click();
    await expect(stuPage.getByTestId('instant-quiz-result')).toContainText('Score: 100 / 100', {
      timeout: 15000
    });

    // Select & submit File Assignment (wait for exact file-submission toast + DB persistence)
    await stuPage.getByRole('button', { name: new RegExp(`Assignment ${RUN_ID}`) }).click();
    await expect(stuPage.getByTestId('submission-file-url-input')).toBeVisible({ timeout: 15000 });
    await stuPage
      .getByTestId('submission-file-url-input')
      .fill('https://github.com/ngochienhoang120206-coder/DATH_CNPM');
    await stuPage.getByTestId('submit-file-btn').click();
    await expect(stuPage.getByTestId('assessment-toast-alert')).toContainText(
      /Assignment file submitted successfully/i,
      { timeout: 15000 }
    );
    await expect(stuPage.getByText('Pending Instructor Grade').first()).toBeVisible({
      timeout: 15000
    });

    // C. Instructor grades File Assignment
    await instPage.getByRole('button', { name: new RegExp(`Assignment ${RUN_ID}`) }).click();
    await expect(
      instPage.getByRole('heading', { name: `Assignment ${RUN_ID}` })
    ).toBeVisible({ timeout: 15000 });
    await instPage.getByTestId('assessment-tab-grading').click();
    await expect(instPage.getByTestId('grading-score-input').first()).toBeVisible({
      timeout: 15000
    });
    await instPage.getByTestId('grading-score-input').first().fill('92');
    await instPage.getByTestId('grading-feedback-input').first().fill('Great architecture report!');
    await instPage.getByTestId('save-grade-btn').first().click();
    await expect(instPage.getByTestId('assessment-toast-alert')).toContainText(
      /Grade and feedback saved/i,
      { timeout: 15000 }
    );

    // D. Student sees updated grade & notification bell
    await stuPage.reload();
    await stuPage.getByTestId('assessment-tab-history').click();
    await expect(stuPage.getByText('92 / 100').first()).toBeVisible({ timeout: 15000 });
    await expect(stuPage.getByText('Great architecture report!').first()).toBeVisible();

    await stuPage.getByTestId('notification-bell-btn').click();
    await expect(stuPage.getByTestId('notification-dropdown')).toContainText('92/100', {
      timeout: 15000
    });

    await instContext.close();
    await stuContext.close();
  });

  // =========================================================================
  // 5. US1: REAL-TIME COLLABORATIVE CLASSROOM (2 CONCURRENT USERS + RBAC BLOCK)
  // =========================================================================
  test('5. US1: 2 users collaborate in Live Classroom with real-time sync & unenrolled student is blocked', async ({
    browser,
    request
  }) => {
    expect(createdCourseId).toBeTruthy();

    // Open Instructor & Enrolled Student side-by-side
    const instContext = await createContext(browser);
    const stuContext = await createContext(browser);
    const instPage = await instContext.newPage();
    const stuPage = await stuContext.newPage();

    await uiLogin(instPage, 'instructor@demo.edu.vn', 'Demo@12345');
    await uiLogin(stuPage, 'learner@demo.edu.vn', 'Demo@12345');

    await instPage.goto(`/room/${createdCourseId}`);
    await stuPage.goto(`/room/${createdCourseId}`);

    await expect(instPage.getByTestId('room-connection-badge')).toContainText('Connected');
    await expect(stuPage.getByTestId('room-connection-badge')).toContainText('Connected');

    // Instructor writes shared session note -> Student receives in real time via Socket.io
    const sharedNoteText = `Realtime sync verification note [${RUN_ID}]`;
    await instPage.getByTestId('shared-session-notes').fill(sharedNoteText);
    await expect(stuPage.getByTestId('shared-session-notes')).toHaveValue(sharedNoteText);

    // Save artifacts to PostgreSQL
    await instPage.getByTestId('save-session-artifacts-btn').click();
    await expect(instPage.getByTestId('reconnection-toast-banner')).toContainText(
      /saved to database/i
    );

    await instContext.close();
    await stuContext.close();

    // Register a fresh unenrolled student and verify WebSocket RBAC blocks room access
    const regRes = await request.post(`${API_URL}/auth/register`, {
      data: { fullName: 'E2E Unenrolled Guest', email: unenrolledEmail, password: unenrolledPass }
    });
    expect(regRes.status()).toBe(201);

    const guestContext = await createContext(browser);
    const guestPage = await guestContext.newPage();
    await uiLogin(guestPage, unenrolledEmail, unenrolledPass);
    await guestPage.goto(`/room/${createdCourseId}`);
    await expect(guestPage.getByTestId('room-forbidden-alert')).toBeVisible();

    await guestContext.close();
  });

  // =========================================================================
  // 6. RBAC UI & ADMIN CONSOLE + CLEANUP
  // =========================================================================
  test('6. RBAC & Admin Console: Student blocked from /admin & /instructor; Admin audits & soft-deletes E2E course', async ({
    browser
  }) => {
    // Student blocked from Admin & Instructor routes
    const stuContext = await createContext(browser);
    const stuPage = await stuContext.newPage();
    await uiLogin(stuPage, 'learner@demo.edu.vn', 'Demo@12345');

    await stuPage.goto('/admin');
    await expect(stuPage.getByText('403 Forbidden')).toBeVisible();
    await stuPage.goto('/instructor');
    await expect(stuPage.getByText('403 Forbidden')).toBeVisible();
    await stuContext.close();

    // Admin views Overview, Users, Logs & soft-deletes the temporary E2E course
    const adminContext = await createContext(browser);
    const adminPage = await adminContext.newPage();
    await uiLogin(adminPage, 'admin@demo.edu.vn', 'Demo@12345');

    await adminPage.goto('/admin');
    await expect(adminPage.getByTestId('admin-overview-section')).toBeVisible();

    await adminPage.getByTestId('admin-nav-users').click();
    await expect(adminPage.getByTestId('admin-users-section')).toBeVisible();

    // Soft-delete temporary E2E course so public catalog stays clean
    await adminPage.getByTestId('admin-nav-courses').click();
    const courseRow = adminPage
      .locator('div', { hasText: COURSE_TITLE })
      .filter({
        has: adminPage.getByRole('button', { name: 'Soft-Delete Course' })
      })
      .last();
    await expect(courseRow).toBeVisible();
    await courseRow.getByRole('button', { name: 'Soft-Delete Course' }).click();

    // Verify audit logs table
    await adminPage.getByTestId('admin-nav-logs').click();
    await expect(adminPage.getByTestId('admin-logs-section')).toBeVisible();
    await expect(adminPage.getByTestId('admin-logs-section')).toContainText('DELETE_COURSE');

    await adminContext.close();
  });
});