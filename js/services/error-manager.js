/*
 * error-manager.js — central client error handling (Milestone 2).
 *
 * One place for: structured logging (console, bounded ring buffer for
 * diagnostics), user-facing toast (handler registered by main.js),
 * and resync requests (handler registered by main.js; e.g. re-read
 * authoritative room state after a local computation failure).
 * report() never throws — error handling must not break the game.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ErrorManager = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_LOG = 50;
  var log = [];
  var toastHandler = null;
  var resyncHandler = null;
  var reportHandler = null;

  function setToastHandler(fn) {
    toastHandler = typeof fn === 'function' ? fn : null;
  }
  function setResyncHandler(fn) {
    resyncHandler = typeof fn === 'function' ? fn : null;
  }
  /* Optional sink for lightweight server error reporting (v3.0.0);
   * main.js decides when reporting is allowed (never offline). */
  function setReportHandler(fn) {
    reportHandler = typeof fn === 'function' ? fn : null;
  }

  /*
   * report(error, context, options?)
   *   context: short stable string, e.g. 'legal-moves', 'session-create'
   *   options: {toast: 'user message'|false, resync: boolean}
   * Returns the stored entry {ts, context, message, code}.
   */
  function report(error, context, options) {
    var opts = options || {};
    var entry = {
      ts: Date.now(),
      context: String(context || 'unknown'),
      message: error && error.message ? String(error.message)
        : String(error == null ? 'unknown error' : error),
      code: error && typeof error.code === 'string' ? error.code : null
    };
    try {
      log.push(entry);
      if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
      if (typeof console !== 'undefined' && console.error) {
        console.error('[ludo] ' + entry.context + ': ' + entry.message);
      }
      if (opts.toast && toastHandler) toastHandler(String(opts.toast));
      if (opts.resync && resyncHandler) resyncHandler(entry);
      if (reportHandler) reportHandler(entry);
    } catch (e) { /* error handling must never throw */ }
    return entry;
  }

  function recent() { return log.slice(); }
  function clear() { log.length = 0; }

  /* Global safety net: uncaught errors are logged, never surfaced as
   * raw browser errors to the player. Installed by main.js. */
  function installGlobalHandlers(target) {
    if (!target || typeof target.addEventListener !== 'function') return false;
    target.addEventListener('error', function (ev) {
      report(ev && (ev.error || ev.message), 'window-error');
    });
    target.addEventListener('unhandledrejection', function (ev) {
      report(ev && ev.reason, 'unhandled-rejection');
    });
    return true;
  }

  return {
    report: report,
    recent: recent,
    clear: clear,
    setToastHandler: setToastHandler,
    setResyncHandler: setResyncHandler,
    setReportHandler: setReportHandler,
    installGlobalHandlers: installGlobalHandlers
  };
});
