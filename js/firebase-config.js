'use strict';
// Firebase configuration for Ludo Arena 3D.
// Project: Ludo Arena 3D (ludo-arena-3d-63991), Spark free plan,
// Realtime Database in asia-southeast1. These are public web client
// values — safe to commit. js/net.js reads this object; nothing else
// in the codebase needs to change if the project ever moves.
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyCaQl5IgAfo-L8NsFvsomXoBpOE2cpUt9Y",
  authDomain: "ludo-arena-3d-63991.firebaseapp.com",
  databaseURL: "https://ludo-arena-3d-63991-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "ludo-arena-3d-63991",
  storageBucket: "ludo-arena-3d-63991.firebasestorage.app",
  messagingSenderId: "831398706604",
  appId: "1:831398706604:web:2ee0d793c079174b7ece09"
};

// True only when real values are in place (not placeholders).
window.FIREBASE_CONFIGURED =
  !!window.FIREBASE_CONFIG &&
  typeof window.FIREBASE_CONFIG.apiKey === "string" &&
  window.FIREBASE_CONFIG.apiKey.indexOf("PASTE") === -1;
