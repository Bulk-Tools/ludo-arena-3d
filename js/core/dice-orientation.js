/*
 * dice-orientation.js — pure 3D-dice face mapping (play-test fix H).
 *
 * BoxGeometry material slots are [+x, -x, +y, -y, +z, -z]; face values
 * per slot are DICE_FACE_VALUES (opposites sum to 7). For a rolled
 * value, axisAngleFor() gives the rotation that brings that value's
 * face normal to +y (top). topFaceForQuaternion() verifies a settled
 * quaternion really shows the intended value on top — unit-tested for
 * all 6 values across yaws in tests/fuzz.test.js.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DiceOrientation = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DICE_FACE_VALUES = [3, 4, 1, 6, 2, 5]; // +x,-x,+y,-y,+z,-z
  var FACE_NORMALS = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]
  ];

  function normalForValue(value) {
    var i = DICE_FACE_VALUES.indexOf(value);
    return i === -1 ? null : FACE_NORMALS[i].slice();
  }

  /* Rotation (axis, angle) bringing value's face to the top (+y). */
  function axisAngleFor(value) {
    switch (value) {
      case 1: return { axis: [1, 0, 0], angle: 0 };
      case 6: return { axis: [1, 0, 0], angle: Math.PI };
      case 2: return { axis: [1, 0, 0], angle: -Math.PI / 2 }; // +z -> +y
      case 5: return { axis: [1, 0, 0], angle: Math.PI / 2 };  // -z -> +y
      case 3: return { axis: [0, 0, 1], angle: Math.PI / 2 };  // +x -> +y
      case 4: return { axis: [0, 0, 1], angle: -Math.PI / 2 }; // -x -> +y
      default: return { axis: [1, 0, 0], angle: 0 };
    }
  }

  function quatFromAxisAngle(axis, angle) {
    var s = Math.sin(angle / 2);
    return {
      x: axis[0] * s, y: axis[1] * s, z: axis[2] * s,
      w: Math.cos(angle / 2)
    };
  }
  function quatMultiply(a, b) {
    return {
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
      w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
    };
  }
  /* Quaternion for a settled die showing `value`, yawed about +y. */
  function quaternionFor(value, yaw) {
    var aa = axisAngleFor(value);
    var q = quatFromAxisAngle(aa.axis, aa.angle);
    if (yaw) {
      q = quatMultiply(quatFromAxisAngle([0, 1, 0], yaw), q);
    }
    return q;
  }
  function rotateVector(q, v) {
    var ux = q.x, uy = q.y, uz = q.z;
    var dot = ux * v[0] + uy * v[1] + uz * v[2];
    var cx = uy * v[2] - uz * v[1];
    var cy = uz * v[0] - ux * v[2];
    var cz = ux * v[1] - uy * v[0];
    var s = q.w * q.w - (ux * ux + uy * uy + uz * uz);
    return [
      2 * dot * ux + s * v[0] + 2 * q.w * cx,
      2 * dot * uy + s * v[1] + 2 * q.w * cy,
      2 * dot * uz + s * v[2] + 2 * q.w * cz
    ];
  }
  /* Which value is on top for quaternion q (nearest +y face normal). */
  function topFaceForQuaternion(q) {
    var best = null;
    var bestY = -Infinity;
    for (var i = 0; i < 6; i++) {
      var n = rotateVector(q, FACE_NORMALS[i]);
      if (n[1] > bestY) { bestY = n[1]; best = DICE_FACE_VALUES[i]; }
    }
    return best;
  }

  return {
    DICE_FACE_VALUES: DICE_FACE_VALUES,
    FACE_NORMALS: FACE_NORMALS,
    normalForValue: normalForValue,
    axisAngleFor: axisAngleFor,
    quaternionFor: quaternionFor,
    topFaceForQuaternion: topFaceForQuaternion
  };
});
