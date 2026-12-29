# Micro-interactions QA Tests

This directory contains Playwright tests to verify the micro-interactions and design system implementation for LocalScribe.

## Test Files

### `micro-interactions.spec.ts`
Core tests for micro-interaction behavior:
- ✅ Buttons and pills have hover-lift behavior (transform changes to matrix on hover)
- ✅ Tabs and menu items do NOT have hover-lift behavior (transform remains none, background changes)
- ✅ Focus rings work correctly on all interactive elements
- ✅ Transition timing is consistent across elements
- ✅ Hover-lift is only applied to appropriate elements (buttons/pills)

### `reduced-motion.spec.ts`
Tests for accessibility with reduced motion preference:
- ✅ App respects `prefers-reduced-motion: reduce` setting
- ✅ Buttons lose transform behavior with reduced motion
- ✅ Color changes are preserved with reduced motion
- ✅ Reduced motion styles are properly scoped

### `app-load.spec.ts`
Tests for app initialization and element presence:
- ✅ App loads successfully
- ✅ Interactive elements are present on page
- ✅ CSS classes are properly applied
- ✅ 3D background helpers are correctly applied

## Running Tests

### Prerequisites
```bash
# Install dependencies
pnpm install

# Install Playwright browsers
npx playwright install
```

### Run Tests
```bash
# Run all tests
pnpm test:e2e

# Run tests with UI
pnpm test:e2e:ui

# Run tests in headed mode (visible browser)
pnpm test:e2e:headed

# Run tests in debug mode
pnpm test:e2e:debug
```

### Test Configuration
- Tests run against the development server at `http://localhost:5173`
- Uses Chromium browser by default
- Generates HTML reports in `playwright-report/`
- Traces are collected on first retry for failed tests

## Test Coverage

The tests verify the following CARD A6 requirements:

1. **Assert .btn and .pill have .hover-lift**
   - Tests verify transform changes from `none` to `matrix(...)` on hover
   - Confirms buttons and pills lift, tabs and menus do not

2. **On hover behavior**
   - **Buttons/pills**: `computed transform` changes to `matrix(...)`
   - **Tabs/menu items**: `computed transform` remains `none`; `computed background color` changes

3. **Reduced motion support**
   - With `prefers-reduced-motion: reduce`, buttons/pills no longer transform
   - Color changes remain functional
   - Transition timing becomes instant (0ms)

4. **Local test execution**
   - All checks pass locally
   - Tests run against live development server
   - Comprehensive coverage of interactive elements

## Test Results

Expected test outcomes:
- ✅ All 3 test files should pass
- ✅ Micro-interactions should work as designed
- ✅ Accessibility features should function correctly
- ✅ No false positives or negatives in behavior detection

## Troubleshooting

If tests fail:
1. Ensure the dev server is running (`pnpm dev`)
2. Check that the app loads correctly at `http://localhost:5173`
3. Verify that interactive elements are present on the page
4. Check browser console for any JavaScript errors
5. Use `--debug` flag to step through test execution
