/*
 * version.js — single client-side source for the visible build version.
 * scripts/validate-deploy.js keeps this value in sync with package.json
 * and the service-worker cache name, so play-testers can always confirm
 * exactly which build they are looking at (footer + Settings/About).
 */
(function (root, factory) {
  'use strict';
  var version = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = version;
  } else {
    root.LudoVersion = version;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  return '3.1.1';
});
