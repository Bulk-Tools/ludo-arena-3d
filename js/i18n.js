/*
 * i18n.js — UI languages for Ludo Arena 3D.
 * English (default), Urdu, Hindi, Arabic, Bengali, Indonesian, Spanish,
 * Portuguese, French. Urdu + Arabic are RTL. Choice saved in localStorage;
 * first visit auto-detects navigator.language.
 * Server log lines are English templates; translateLog() renders the common
 * patterns in the player's language client-side.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.I18N = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LANGS = [
    { code: 'en', label: 'English' },
    { code: 'ur', label: 'اردو' },
    { code: 'hi', label: 'हिन्दी' },
    { code: 'ar', label: 'العربية' },
    { code: 'bn', label: 'বাংলা' },
    { code: 'id', label: 'Bahasa Indonesia' },
    { code: 'es', label: 'Español' },
    { code: 'pt', label: 'Português' },
    { code: 'fr', label: 'Français' }
  ];
  var RTL_LANGS = ['ur', 'ar'];

  var STRINGS = {
    en: {
      tagline: 'Roll, race and capture your way home — against friends, strangers, or the computer.',
      yourName: 'Your name', quickMatch: 'Quick Match',
      quickHint: 'Jump straight into a game with players waiting now.',
      createRoom: 'Create Room', roomNameOptional: 'Room name (optional)',
      createHint: 'Share the invite link and play with friends.',
      vsComputer: 'Play vs Computer',
      vsHint: 'Three computer rivals, no waiting. No connection needed.',
      liveRooms: 'Live rooms', featured: 'Featured live games',
      noRooms: 'No rooms yet. Create one and share the invite link — or start a Quick Match.',
      noSignIn: 'No sign-in. Free to play.', or: 'or',
      join: 'Join', watch: 'Watch', waiting: 'Waiting', playing: 'Playing',
      leave: 'Leave', ready: 'Ready', notReady: 'Not ready', startGame: 'Start Game',
      roomCode: 'Room code', inviteLink: 'Invite link', copy: 'Copy', copied: 'Copied',
      roll: 'Roll', rolled: 'Rolled {n}', move: 'Move',
      yourTurn: 'Your turn — roll the dice', tapPiece: 'Tap a glowing piece',
      youRolled: 'You rolled {n}', noMoves: 'No moves — turn passes',
      isPlaying: '{name} is playing', nameRolled: '{name} rolled {n}',
      wins: '{name} wins', spectating: 'Spectating', moves: 'Moves',
      settings: 'Settings', howToPlay: 'How to Play', privacy: 'Privacy',
      fairPlay: 'Fair Play', language: 'Language', sound: 'Sound', volume: 'Volume',
      quality: 'Quality', autoRotate: 'Camera auto-rotate', largeText: 'Large text',
      reducedMotion: 'Reduced motion', highContrast: 'High contrast',
      fullscreen: 'Fullscreen', share: 'Share invite', close: 'Close',
      chat: 'Chat', send: 'Send', typeMessage: 'Type a message…',
      lobbyChat: 'Lobby chat', friends: 'Friends', leaderboard: 'Leaderboard',
      addFriend: 'Add friend', friendCode: 'Friend code', yourCode: 'Your friend code',
      online: 'online', offline: 'offline', inGame: 'in game',
      rejoin: 'Rejoin a game', rejoinTitle: 'Phone dies? Rejoin easily',
      rejoinHelp: 'Phone battery dead? Open this link on any phone to get your seat back. Keep it private — anyone with this link can take your seat.',
      rejoinCode: 'Rejoin code', copyRejoin: 'Copy rejoin link',
      profile: 'Profile', level: 'Level', rating: 'Rating',
      gamesPlayed: 'Games played', gamesWon: 'Games won', captures: 'Captures',
      rematch: 'Rematch', backToLobby: 'Back to Lobby', shareResult: 'Share result',
      options: 'Game options', pieces: 'Pieces per player', turnTime: 'Turn time',
      captureBonus: 'Capture bonus turn', sixBonus: 'Roll-6 bonus turn',
      exactFinish: 'Exact finish', bounceFinish: 'Bounce-back finish',
      botLevel: 'Bot level', easy: 'Easy', normal: 'Normal', hard: 'Hard',
      privateRoom: 'Private room (invite only)',
      seconds: '{n}s', timeUp: 'Time up — auto-moved',
      threeSixes: '{color} rolled three 6s — turn forfeited',
      ranOut: '{color} ran out of time',
      report: 'Report', block: 'Block', unblock: 'Unblock', invite: 'Invite',
      streak: '{n} day streak', connecting: 'Reconnecting…',
      welcome: 'Welcome to the Arena', play: 'Play',
      nameHelp: 'Pick a name other players will see. No sign-in needed.'
    },
    ur: {
      tagline: 'پانسہ پھینکیں، دوڑیں اور گھر پہنچیں — دوستوں، اجنبیوں یا کمپیوٹر کے خلاف۔',
      yourName: 'آپ کا نام', quickMatch: 'فوری میچ',
      quickHint: 'انتظار کرنے والے کھلاڑیوں کے ساتھ فوراً کھیل شروع کریں۔',
      createRoom: 'روم بنائیں', roomNameOptional: 'روم کا نام (اختیاری)',
      createHint: 'دعوت کا لنک بھیجیں اور دوستوں کے ساتھ کھیلیں۔',
      vsComputer: 'کمپیوٹر کے خلاف کھیلیں',
      vsHint: 'تین کمپیوٹر حریف، کوئی انتظار نہیں۔ انٹرنیٹ کی ضرورت نہیں۔',
      liveRooms: 'لائیو رومز', featured: 'نمایاں لائیو کھیل',
      noRooms: 'ابھی کوئی روم نہیں۔ ایک بنائیں اور لنک بھیجیں — یا فوری میچ شروع کریں۔',
      noSignIn: 'سائن ان نہیں۔ مفت کھیلیں۔', or: 'یا',
      join: 'شامل ہوں', watch: 'دیکھیں', waiting: 'انتظار', playing: 'کھیل جاری',
      leave: 'چھوڑیں', ready: 'تیار', notReady: 'تیار نہیں', startGame: 'کھیل شروع کریں',
      roomCode: 'روم کوڈ', inviteLink: 'دعوت لنک', copy: 'کاپی', copied: 'کاپی ہو گیا',
      roll: 'پانسہ', rolled: '{n} آیا', move: 'چلیں',
      yourTurn: 'آپ کی باری — پانسہ پھینکیں', tapPiece: 'چمکتی گوٹی کو چھوئیں',
      youRolled: 'آپ کا {n} آیا', noMoves: 'کوئی چال نہیں — باری ختم',
      isPlaying: '{name} کھیل رہا ہے', nameRolled: '{name} کا {n} آیا',
      wins: '{name} جیت گیا', spectating: 'دیکھ رہے ہیں', moves: 'چالیں',
      settings: 'ترتیبات', howToPlay: 'کھیل کیسے کھیلیں', privacy: 'رازداری',
      fairPlay: 'منصفانہ کھیل', language: 'زبان', sound: 'آواز', volume: 'آواز کی سطح',
      quality: 'معیار', autoRotate: 'کیمرہ خود گھومے', largeText: 'بڑا متن',
      reducedMotion: 'کم حرکت', highContrast: 'زیادہ کنٹراسٹ',
      fullscreen: 'فل اسکرین', share: 'دعوت بھیجیں', close: 'بند کریں',
      chat: 'چیٹ', send: 'بھیجیں', typeMessage: 'پیغام لکھیں…',
      lobbyChat: 'لابی چیٹ', friends: 'دوست', leaderboard: 'لیڈر بورڈ',
      addFriend: 'دوست شامل کریں', friendCode: 'دوست کوڈ', yourCode: 'آپ کا دوست کوڈ',
      online: 'آن لائن', offline: 'آف لائن', inGame: 'کھیل میں',
      rejoin: 'کھیل میں واپس آئیں', rejoinTitle: 'فون بند ہو جائے؟ آسانی سے واپس آئیں',
      rejoinHelp: 'فون کی بیٹری ختم؟ یہ لنک کسی بھی فون پر کھولیں اور اپنی جگہ واپس لیں۔ اسے خفیہ رکھیں — جس کے پاس یہ لنک ہو وہ آپ کی جگہ لے سکتا ہے۔',
      rejoinCode: 'واپسی کوڈ', copyRejoin: 'واپسی لنک کاپی کریں',
      profile: 'پروفائل', level: 'درجہ', rating: 'ریٹنگ',
      gamesPlayed: 'کھیلے گئے کھیل', gamesWon: 'جیتے گئے کھیل', captures: 'گرفتاریاں',
      rematch: 'دوبارہ کھیل', backToLobby: 'لابی میں واپس', shareResult: 'نتیجہ بھیجیں',
      options: 'کھیل کے اختیارات', pieces: 'ہر کھلاڑی کی گوٹیاں', turnTime: 'باری کا وقت',
      captureBonus: 'گرفتاری پر اضافی باری', sixBonus: 'چھ پر اضافی باری',
      exactFinish: 'بالکل درست اختتام', bounceFinish: 'واپس اچھل کر اختتام',
      botLevel: 'بوٹ کی سطح', easy: 'آسان', normal: 'عام', hard: 'مشکل',
      privateRoom: 'نجی روم (صرف دعوت)',
      seconds: '{n} سیکنڈ', timeUp: 'وقت ختم — خودکار چال',
      threeSixes: '{color} کے تین چھ آئے — باری ختم',
      ranOut: '{color} کا وقت ختم ہو گیا',
      report: 'رپورٹ', block: 'بلاک', unblock: 'ان بلاک', invite: 'دعوت دیں',
      streak: '{n} دن کا سلسلہ', connecting: 'دوبارہ جڑ رہے ہیں…',
      welcome: 'ارینا میں خوش آمدید', play: 'کھیلیں',
      nameHelp: 'ایک نام چنیں جو دوسرے کھلاڑی دیکھیں گے۔ سائن ان کی ضرورت نہیں۔'
    },
    hi: {
      tagline: 'पासा फेंकें, दौड़ें और घर पहुँचें — दोस्तों, अजनबियों या कंप्यूटर के खिलाफ।',
      yourName: 'आपका नाम', quickMatch: 'त्वरित मैच',
      quickHint: 'इंतज़ार कर रहे खिलाड़ियों के साथ तुरंत खेल शुरू करें।',
      createRoom: 'रूम बनाएँ', roomNameOptional: 'रूम का नाम (वैकल्पिक)',
      createHint: 'आमंत्रण लिंक भेजें और दोस्तों के साथ खेलें।',
      vsComputer: 'कंप्यूटर के खिलाफ खेलें',
      vsHint: 'तीन कंप्यूटर प्रतिद्वंद्वी, कोई इंतज़ार नहीं। इंटरनेट की ज़रूरत नहीं।',
      liveRooms: 'लाइव रूम', featured: 'चुनिंदा लाइव खेल',
      noRooms: 'अभी कोई रूम नहीं। एक बनाएँ और लिंक भेजें — या त्वरित मैच शुरू करें।',
      noSignIn: 'साइन-इन नहीं। मुफ़्त खेलें।', or: 'या',
      join: 'जुड़ें', watch: 'देखें', waiting: 'इंतज़ार', playing: 'खेल जारी',
      leave: 'छोड़ें', ready: 'तैयार', notReady: 'तैयार नहीं', startGame: 'खेल शुरू करें',
      roomCode: 'रूम कोड', inviteLink: 'आमंत्रण लिंक', copy: 'कॉपी', copied: 'कॉपी हो गया',
      roll: 'पासा', rolled: '{n} आया', move: 'चलें',
      yourTurn: 'आपकी बारी — पासा फेंकें', tapPiece: 'चमकती गोटी को छुएँ',
      youRolled: 'आपका {n} आया', noMoves: 'कोई चाल नहीं — बारी समाप्त',
      isPlaying: '{name} खेल रहा है', nameRolled: '{name} का {n} आया',
      wins: '{name} जीत गया', spectating: 'देख रहे हैं', moves: 'चालें',
      settings: 'सेटिंग्स', howToPlay: 'कैसे खेलें', privacy: 'गोपनीयता',
      fairPlay: 'निष्पक्ष खेल', language: 'भाषा', sound: 'ध्वनि', volume: 'आवाज़',
      quality: 'गुणवत्ता', autoRotate: 'कैमरा ऑटो-रोटेट', largeText: 'बड़ा पाठ',
      reducedMotion: 'कम गति', highContrast: 'उच्च कंट्रास्ट',
      fullscreen: 'फुल स्क्रीन', share: 'आमंत्रण भेजें', close: 'बंद करें',
      chat: 'चैट', send: 'भेजें', typeMessage: 'संदेश लिखें…',
      lobbyChat: 'लॉबी चैट', friends: 'दोस्त', leaderboard: 'लीडरबोर्ड',
      addFriend: 'दोस्त जोड़ें', friendCode: 'दोस्त कोड', yourCode: 'आपका दोस्त कोड',
      online: 'ऑनलाइन', offline: 'ऑफ़लाइन', inGame: 'खेल में',
      rejoin: 'खेल में वापस आएँ', rejoinTitle: 'फ़ोन बंद हो जाए? आसानी से वापस आएँ',
      rejoinHelp: 'फ़ोन की बैटरी ख़त्म? यह लिंक किसी भी फ़ोन पर खोलें और अपनी जगह वापस लें। इसे निजी रखें — जिसके पास यह लिंक है वह आपकी जगह ले सकता है।',
      rejoinCode: 'वापसी कोड', copyRejoin: 'वापसी लिंक कॉपी करें',
      profile: 'प्रोफ़ाइल', level: 'स्तर', rating: 'रेटिंग',
      gamesPlayed: 'खेले गए खेल', gamesWon: 'जीते गए खेल', captures: 'पकड़',
      rematch: 'फिर से खेलें', backToLobby: 'लॉबी में वापस', shareResult: 'परिणाम भेजें',
      options: 'खेल विकल्प', pieces: 'प्रति खिलाड़ी गोटियाँ', turnTime: 'बारी का समय',
      captureBonus: 'पकड़ पर अतिरिक्त बारी', sixBonus: 'छह पर अतिरिक्त बारी',
      exactFinish: 'सटीक समापन', bounceFinish: 'वापस उछलकर समापन',
      botLevel: 'बॉट स्तर', easy: 'आसान', normal: 'सामान्य', hard: 'कठिन',
      privateRoom: 'निजी रूम (केवल आमंत्रण)',
      seconds: '{n} सेकंड', timeUp: 'समय समाप्त — ऑटो चाल',
      threeSixes: '{color} के तीन छह आए — बारी समाप्त',
      ranOut: '{color} का समय समाप्त',
      report: 'रिपोर्ट', block: 'ब्लॉक', unblock: 'अनब्लॉक', invite: 'आमंत्रित करें',
      streak: '{n} दिन की लड़ी', connecting: 'फिर से जुड़ रहे हैं…',
      welcome: 'अरीना में स्वागत है', play: 'खेलें',
      nameHelp: 'एक नाम चुनें जो अन्य खिलाड़ी देखेंगे। साइन-इन की ज़रूरत नहीं।'
    },
    ar: {
      tagline: 'ارمِ النرد واركض واقبض على طريقك إلى البيت — ضد الأصدقاء أو الغرباء أو الكمبيوتر.',
      yourName: 'اسمك', quickMatch: 'مباراة سريعة',
      quickHint: 'ادخل مباشرة في لعبة مع لاعبين ينتظرون الآن.',
      createRoom: 'إنشاء غرفة', roomNameOptional: 'اسم الغرفة (اختياري)',
      createHint: 'شارك رابط الدعوة والعب مع الأصدقاء.',
      vsComputer: 'العب ضد الكمبيوتر',
      vsHint: 'ثلاثة منافسين من الكمبيوتر، بدون انتظار. لا حاجة للاتصال.',
      liveRooms: 'الغرف المباشرة', featured: 'ألعاب مباشرة مميزة',
      noRooms: 'لا غرف بعد. أنشئ واحدة وشارك رابط الدعوة — أو ابدأ مباراة سريعة.',
      noSignIn: 'بدون تسجيل دخول. العب مجانًا.', or: 'أو',
      join: 'انضم', watch: 'شاهد', waiting: 'بالانتظار', playing: 'جارية',
      leave: 'مغادرة', ready: 'جاهز', notReady: 'غير جاهز', startGame: 'ابدأ اللعبة',
      roomCode: 'رمز الغرفة', inviteLink: 'رابط الدعوة', copy: 'نسخ', copied: 'تم النسخ',
      roll: 'ارمِ', rolled: 'جاء {n}', move: 'حرّك',
      yourTurn: 'دورك — ارمِ النرد', tapPiece: 'المس القطعة المتوهجة',
      youRolled: 'جاءك {n}', noMoves: 'لا حركات — ينتهي الدور',
      isPlaying: '{name} يلعب', nameRolled: 'جاء {name} الرقم {n}',
      wins: '{name} يفوز', spectating: 'تشاهد', moves: 'الحركات',
      settings: 'الإعدادات', howToPlay: 'كيف تلعب', privacy: 'الخصوصية',
      fairPlay: 'اللعب النزيه', language: 'اللغة', sound: 'الصوت', volume: 'مستوى الصوت',
      quality: 'الجودة', autoRotate: 'تدوير الكاميرا تلقائيًا', largeText: 'نص كبير',
      reducedMotion: 'تقليل الحركة', highContrast: 'تباين عالٍ',
      fullscreen: 'ملء الشاشة', share: 'شارك الدعوة', close: 'إغلاق',
      chat: 'الدردشة', send: 'إرسال', typeMessage: 'اكتب رسالة…',
      lobbyChat: 'دردشة الردهة', friends: 'الأصدقاء', leaderboard: 'لوحة الصدارة',
      addFriend: 'إضافة صديق', friendCode: 'رمز الصديق', yourCode: 'رمز الصديق الخاص بك',
      online: 'متصل', offline: 'غير متصل', inGame: 'في لعبة',
      rejoin: 'العودة إلى لعبة', rejoinTitle: 'مات الهاتف؟ عد بسهولة',
      rejoinHelp: 'نفدت بطارية الهاتف؟ افتح هذا الرابط على أي هاتف لاستعادة مقعدك. احتفظ به خاصًا — أي شخص لديه الرابط يمكنه أخذ مقعدك.',
      rejoinCode: 'رمز العودة', copyRejoin: 'نسخ رابط العودة',
      profile: 'الملف الشخصي', level: 'المستوى', rating: 'التقييم',
      gamesPlayed: 'الألعاب الملعوبة', gamesWon: 'الألعاب المربوحة', captures: 'الأسر',
      rematch: 'إعادة اللعب', backToLobby: 'عودة إلى الردهة', shareResult: 'شارك النتيجة',
      options: 'خيارات اللعبة', pieces: 'القطع لكل لاعب', turnTime: 'وقت الدور',
      captureBonus: 'دور إضافي عند الأسر', sixBonus: 'دور إضافي عند الستة',
      exactFinish: 'إنهاء دقيق', bounceFinish: 'إنهاء بالارتداد',
      botLevel: 'مستوى الروبوت', easy: 'سهل', normal: 'عادي', hard: 'صعب',
      privateRoom: 'غرفة خاصة (بالدعوة فقط)',
      seconds: '{n} ثانية', timeUp: 'انتهى الوقت — حركة تلقائية',
      threeSixes: '{color} رمى ثلاث ستات — خسر الدور',
      ranOut: 'انتهى وقت {color}',
      report: 'إبلاغ', block: 'حظر', unblock: 'إلغاء الحظر', invite: 'ادعُ',
      streak: 'سلسلة {n} يوم', connecting: 'جارٍ إعادة الاتصال…',
      welcome: 'مرحبًا بك في الساحة', play: 'العب',
      nameHelp: 'اختر اسمًا يراه اللاعبون الآخرون. لا حاجة لتسجيل الدخول.'
    },
    bn: {
      tagline: 'ছক্কা ফেলুন, দৌড়ান আর ঘরে পৌঁছান — বন্ধু, অপরিচিত বা কম্পিউটারের বিরুদ্ধে।',
      yourName: 'আপনার নাম', quickMatch: 'দ্রুত ম্যাচ',
      quickHint: 'অপেক্ষমাণ খেলোয়াড়দের সঙ্গে সরাসরি খেলা শুরু করুন।',
      createRoom: 'রুম তৈরি করুন', roomNameOptional: 'রুমের নাম (ঐচ্ছিক)',
      createHint: 'আমন্ত্রণ লিংক পাঠান আর বন্ধুদের সঙ্গে খেলুন।',
      vsComputer: 'কম্পিউটারের বিরুদ্ধে খেলুন',
      vsHint: 'তিনজন কম্পিউটার প্রতিদ্বন্দ্বী, অপেক্ষা নেই। ইন্টারনেট লাগবে না।',
      liveRooms: 'লাইভ রুম', featured: 'বিশেষ লাইভ খেলা',
      noRooms: 'এখনো কোনো রুম নেই। একটি তৈরি করে লিংক পাঠান — বা দ্রুত ম্যাচ শুরু করুন।',
      noSignIn: 'সাইন-ইন নেই। ফ্রি খেলুন।', or: 'অথবা',
      join: 'যোগ দিন', watch: 'দেখুন', waiting: 'অপেক্ষা', playing: 'খেলা চলছে',
      leave: 'ছাড়ুন', ready: 'প্রস্তুত', notReady: 'প্রস্তুত নয়', startGame: 'খেলা শুরু করুন',
      roomCode: 'রুম কোড', inviteLink: 'আমন্ত্রণ লিংক', copy: 'কপি', copied: 'কপি হয়েছে',
      roll: 'ছক্কা', rolled: '{n} এসেছে', move: 'চলুন',
      yourTurn: 'আপনার পালা — ছক্কা ফেলুন', tapPiece: 'জ্বলজ্বলে গুটি ছুঁয়ে দিন',
      youRolled: 'আপনার {n} এসেছে', noMoves: 'কোনো চাল নেই — পালা শেষ',
      isPlaying: '{name} খেলছে', nameRolled: '{name}-এর {n} এসেছে',
      wins: '{name} জিতেছে', spectating: 'দেখছেন', moves: 'চাল',
      settings: 'সেটিংস', howToPlay: 'কীভাবে খেলবেন', privacy: 'গোপনীয়তা',
      fairPlay: 'ন্যায্য খেলা', language: 'ভাষা', sound: 'শব্দ', volume: 'ভলিউম',
      quality: 'মান', autoRotate: 'ক্যামেরা অটো-ঘূর্ণন', largeText: 'বড় লেখা',
      reducedMotion: 'কম গতি', highContrast: 'উচ্চ কনট্রাস্ট',
      fullscreen: 'ফুল স্ক্রিন', share: 'আমন্ত্রণ পাঠান', close: 'বন্ধ করুন',
      chat: 'চ্যাট', send: 'পাঠান', typeMessage: 'বার্তা লিখুন…',
      lobbyChat: 'লবি চ্যাট', friends: 'বন্ধু', leaderboard: 'লিডারবোর্ড',
      addFriend: 'বন্ধু যোগ করুন', friendCode: 'বন্ধু কোড', yourCode: 'আপনার বন্ধু কোড',
      online: 'অনলাইন', offline: 'অফলাইন', inGame: 'খেলায়',
      rejoin: 'খেলায় ফিরুন', rejoinTitle: 'ফোন বন্ধ? সহজে ফিরুন',
      rejoinHelp: 'ফোনের ব্যাটারি শেষ? যেকোনো ফোনে এই লিংক খুলে আপনার আসন ফিরে পান। গোপন রাখুন — যার কাছে লিংক আছে সে আপনার আসন নিতে পারে।',
      rejoinCode: 'ফেরার কোড', copyRejoin: 'ফেরার লিংক কপি করুন',
      profile: 'প্রোফাইল', level: 'স্তর', rating: 'রেটিং',
      gamesPlayed: 'খেলা ম্যাচ', gamesWon: 'জেতা ম্যাচ', captures: 'ধরা',
      rematch: 'আবার খেলুন', backToLobby: 'লবিতে ফিরুন', shareResult: 'ফলাফল পাঠান',
      options: 'খেলার বিকল্প', pieces: 'প্রতি খেলোয়াড়ের গুটি', turnTime: 'পালার সময়',
      captureBonus: 'ধরলে বাড়তি পালা', sixBonus: 'ছয়ে বাড়তি পালা',
      exactFinish: 'ঠিকঠাক শেষ', bounceFinish: 'ফিরে এসে শেষ',
      botLevel: 'বটের স্তর', easy: 'সহজ', normal: 'সাধারণ', hard: 'কঠিন',
      privateRoom: 'ব্যক্তিগত রুম (শুধু আমন্ত্রণ)',
      seconds: '{n} সেকেন্ড', timeUp: 'সময় শেষ — অটো চাল',
      threeSixes: '{color}-এর তিনটি ছয় — পালা বাতিল',
      ranOut: '{color}-এর সময় শেষ',
      report: 'রিপোর্ট', block: 'ব্লক', unblock: 'আনব্লক', invite: 'আমন্ত্রণ',
      streak: '{n} দিনের ধারা', connecting: 'আবার যুক্ত হচ্ছে…',
      welcome: 'অ্যারেনায় স্বাগতম', play: 'খেলুন',
      nameHelp: 'একটি নাম বেছে নিন যা অন্যরা দেখবে। সাইন-ইন লাগবে না।'
    },
    id: {
      tagline: 'Lempar dadu, balapan, dan tangkap jalan pulangmu — melawan teman, orang asing, atau komputer.',
      yourName: 'Namamu', quickMatch: 'Pertandingan Cepat',
      quickHint: 'Langsung masuk permainan dengan pemain yang menunggu.',
      createRoom: 'Buat Ruang', roomNameOptional: 'Nama ruang (opsional)',
      createHint: 'Bagikan tautan undangan dan main bersama teman.',
      vsComputer: 'Main vs Komputer',
      vsHint: 'Tiga lawan komputer, tanpa menunggu. Tanpa koneksi.',
      liveRooms: 'Ruang langsung', featured: 'Permainan langsung pilihan',
      noRooms: 'Belum ada ruang. Buat satu dan bagikan tautannya — atau mulai Pertandingan Cepat.',
      noSignIn: 'Tanpa masuk. Gratis dimainkan.', or: 'atau',
      join: 'Gabung', watch: 'Tonton', waiting: 'Menunggu', playing: 'Bermain',
      leave: 'Keluar', ready: 'Siap', notReady: 'Belum siap', startGame: 'Mulai Permainan',
      roomCode: 'Kode ruang', inviteLink: 'Tautan undangan', copy: 'Salin', copied: 'Disalin',
      roll: 'Lempar', rolled: 'Dapat {n}', move: 'Gerak',
      yourTurn: 'Giliranmu — lempar dadu', tapPiece: 'Ketuk bidak yang bersinar',
      youRolled: 'Kamu dapat {n}', noMoves: 'Tidak ada gerakan — giliran lewat',
      isPlaying: '{name} sedang bermain', nameRolled: '{name} dapat {n}',
      wins: '{name} menang', spectating: 'Menonton', moves: 'Gerakan',
      settings: 'Pengaturan', howToPlay: 'Cara Bermain', privacy: 'Privasi',
      fairPlay: 'Permainan Adil', language: 'Bahasa', sound: 'Suara', volume: 'Volume',
      quality: 'Kualitas', autoRotate: 'Kamera berputar otomatis', largeText: 'Teks besar',
      reducedMotion: 'Gerakan dikurangi', highContrast: 'Kontras tinggi',
      fullscreen: 'Layar penuh', share: 'Bagikan undangan', close: 'Tutup',
      chat: 'Obrolan', send: 'Kirim', typeMessage: 'Ketik pesan…',
      lobbyChat: 'Obrolan lobi', friends: 'Teman', leaderboard: 'Papan peringkat',
      addFriend: 'Tambah teman', friendCode: 'Kode teman', yourCode: 'Kode temanmu',
      online: 'online', offline: 'offline', inGame: 'dalam permainan',
      rejoin: 'Masuk lagi ke permainan', rejoinTitle: 'Ponsel mati? Masuk lagi dengan mudah',
      rejoinHelp: 'Baterai ponsel habis? Buka tautan ini di ponsel mana pun untuk mendapatkan kursimu kembali. Rahasiakan — siapa pun dengan tautan ini bisa mengambil kursimu.',
      rejoinCode: 'Kode masuk lagi', copyRejoin: 'Salin tautan masuk lagi',
      profile: 'Profil', level: 'Level', rating: 'Peringkat',
      gamesPlayed: 'Permainan dimainkan', gamesWon: 'Permainan dimenangkan', captures: 'Tangkapan',
      rematch: 'Main lagi', backToLobby: 'Kembali ke Lobi', shareResult: 'Bagikan hasil',
      options: 'Opsi permainan', pieces: 'Bidak per pemain', turnTime: 'Waktu giliran',
      captureBonus: 'Giliran bonus tangkapan', sixBonus: 'Giliran bonus angka 6',
      exactFinish: 'Selesai tepat', bounceFinish: 'Selesai memantul',
      botLevel: 'Level bot', easy: 'Mudah', normal: 'Normal', hard: 'Sulit',
      privateRoom: 'Ruang pribadi (undangan saja)',
      seconds: '{n} detik', timeUp: 'Waktu habis — gerak otomatis',
      threeSixes: '{color} dapat tiga angka 6 — giliran hangus',
      ranOut: 'Waktu {color} habis',
      report: 'Laporkan', block: 'Blokir', unblock: 'Buka blokir', invite: 'Undang',
      streak: 'Rentetan {n} hari', connecting: 'Menyambung lagi…',
      welcome: 'Selamat datang di Arena', play: 'Main',
      nameHelp: 'Pilih nama yang dilihat pemain lain. Tanpa masuk.'
    },
    es: {
      tagline: 'Tira, corre y captura tu camino a casa — contra amigos, desconocidos o la computadora.',
      yourName: 'Tu nombre', quickMatch: 'Partida rápida',
      quickHint: 'Entra directo a una partida con jugadores esperando.',
      createRoom: 'Crear sala', roomNameOptional: 'Nombre de sala (opcional)',
      createHint: 'Comparte el enlace de invitación y juega con amigos.',
      vsComputer: 'Jugar contra la computadora',
      vsHint: 'Tres rivales de computadora, sin esperar. Sin conexión.',
      liveRooms: 'Salas en vivo', featured: 'Partidas en vivo destacadas',
      noRooms: 'Aún no hay salas. Crea una y comparte el enlace — o empieza una partida rápida.',
      noSignIn: 'Sin registro. Gratis.', or: 'o',
      join: 'Unirse', watch: 'Mirar', waiting: 'Esperando', playing: 'Jugando',
      leave: 'Salir', ready: 'Listo', notReady: 'No listo', startGame: 'Empezar partida',
      roomCode: 'Código de sala', inviteLink: 'Enlace de invitación', copy: 'Copiar', copied: 'Copiado',
      roll: 'Tirar', rolled: 'Salió {n}', move: 'Mover',
      yourTurn: 'Tu turno — tira el dado', tapPiece: 'Toca una ficha brillante',
      youRolled: 'Te salió {n}', noMoves: 'Sin movimientos — pasa el turno',
      isPlaying: '{name} está jugando', nameRolled: 'A {name} le salió {n}',
      wins: '{name} gana', spectating: 'Espectando', moves: 'Movimientos',
      settings: 'Ajustes', howToPlay: 'Cómo jugar', privacy: 'Privacidad',
      fairPlay: 'Juego limpio', language: 'Idioma', sound: 'Sonido', volume: 'Volumen',
      quality: 'Calidad', autoRotate: 'Cámara giratoria', largeText: 'Texto grande',
      reducedMotion: 'Movimiento reducido', highContrast: 'Contraste alto',
      fullscreen: 'Pantalla completa', share: 'Compartir invitación', close: 'Cerrar',
      chat: 'Chat', send: 'Enviar', typeMessage: 'Escribe un mensaje…',
      lobbyChat: 'Chat del vestíbulo', friends: 'Amigos', leaderboard: 'Clasificación',
      addFriend: 'Añadir amigo', friendCode: 'Código de amigo', yourCode: 'Tu código de amigo',
      online: 'en línea', offline: 'desconectado', inGame: 'en partida',
      rejoin: 'Volver a una partida', rejoinTitle: '¿Se apagó el teléfono? Vuelve fácil',
      rejoinHelp: '¿Batería agotada? Abre este enlace en cualquier teléfono para recuperar tu sitio. Guárdalo en privado — cualquiera con el enlace puede tomar tu sitio.',
      rejoinCode: 'Código de regreso', copyRejoin: 'Copiar enlace de regreso',
      profile: 'Perfil', level: 'Nivel', rating: 'Puntuación',
      gamesPlayed: 'Partidas jugadas', gamesWon: 'Partidas ganadas', captures: 'Capturas',
      rematch: 'Revancha', backToLobby: 'Volver al vestíbulo', shareResult: 'Compartir resultado',
      options: 'Opciones de partida', pieces: 'Fichas por jugador', turnTime: 'Tiempo por turno',
      captureBonus: 'Turno extra al capturar', sixBonus: 'Turno extra al sacar 6',
      exactFinish: 'Final exacto', bounceFinish: 'Final con rebote',
      botLevel: 'Nivel del robot', easy: 'Fácil', normal: 'Normal', hard: 'Difícil',
      privateRoom: 'Sala privada (solo invitación)',
      seconds: '{n} s', timeUp: 'Tiempo agotado — movimiento automático',
      threeSixes: '{color} sacó tres 6 — turno perdido',
      ranOut: 'A {color} se le acabó el tiempo',
      report: 'Denunciar', block: 'Bloquear', unblock: 'Desbloquear', invite: 'Invitar',
      streak: 'Racha de {n} días', connecting: 'Reconectando…',
      welcome: 'Bienvenido a la Arena', play: 'Jugar',
      nameHelp: 'Elige un nombre que verán otros jugadores. Sin registro.'
    },
    pt: {
      tagline: 'Role, corra e capture seu caminho para casa — contra amigos, estranhos ou o computador.',
      yourName: 'Seu nome', quickMatch: 'Partida rápida',
      quickHint: 'Entre direto numa partida com jogadores esperando.',
      createRoom: 'Criar sala', roomNameOptional: 'Nome da sala (opcional)',
      createHint: 'Partilhe o link de convite e jogue com amigos.',
      vsComputer: 'Jogar contra o computador',
      vsHint: 'Três rivais de computador, sem esperar. Sem conexão.',
      liveRooms: 'Salas ao vivo', featured: 'Jogos ao vivo em destaque',
      noRooms: 'Ainda sem salas. Crie uma e partilhe o link — ou comece uma partida rápida.',
      noSignIn: 'Sem registo. Grátis.', or: 'ou',
      join: 'Entrar', watch: 'Assistir', waiting: 'Aguardando', playing: 'Jogando',
      leave: 'Sair', ready: 'Pronto', notReady: 'Não pronto', startGame: 'Começar jogo',
      roomCode: 'Código da sala', inviteLink: 'Link de convite', copy: 'Copiar', copied: 'Copiado',
      roll: 'Rolar', rolled: 'Saiu {n}', move: 'Mover',
      yourTurn: 'Sua vez — role o dado', tapPiece: 'Toque numa peça brilhante',
      youRolled: 'Você tirou {n}', noMoves: 'Sem movimentos — a vez passa',
      isPlaying: '{name} está jogando', nameRolled: '{name} tirou {n}',
      wins: '{name} vence', spectating: 'Assistindo', moves: 'Movimentos',
      settings: 'Definições', howToPlay: 'Como jogar', privacy: 'Privacidade',
      fairPlay: 'Jogo limpo', language: 'Idioma', sound: 'Som', volume: 'Volume',
      quality: 'Qualidade', autoRotate: 'Câmara giratória', largeText: 'Texto grande',
      reducedMotion: 'Movimento reduzido', highContrast: 'Contraste alto',
      fullscreen: 'Ecrã inteiro', share: 'Partilhar convite', close: 'Fechar',
      chat: 'Conversa', send: 'Enviar', typeMessage: 'Escreva uma mensagem…',
      lobbyChat: 'Conversa do saguão', friends: 'Amigos', leaderboard: 'Classificação',
      addFriend: 'Adicionar amigo', friendCode: 'Código de amigo', yourCode: 'Seu código de amigo',
      online: 'online', offline: 'offline', inGame: 'em jogo',
      rejoin: 'Voltar a um jogo', rejoinTitle: 'O telemóvel morreu? Volte fácil',
      rejoinHelp: 'Bateria acabou? Abra este link em qualquer telemóvel para recuperar seu lugar. Mantenha privado — quem tiver o link pode tomar seu lugar.',
      rejoinCode: 'Código de retorno', copyRejoin: 'Copiar link de retorno',
      profile: 'Perfil', level: 'Nível', rating: 'Pontuação',
      gamesPlayed: 'Jogos jogados', gamesWon: 'Jogos vencidos', captures: 'Capturas',
      rematch: 'Revanche', backToLobby: 'Voltar ao saguão', shareResult: 'Partilhar resultado',
      options: 'Opções de jogo', pieces: 'Peças por jogador', turnTime: 'Tempo da vez',
      captureBonus: 'Vez extra ao capturar', sixBonus: 'Vez extra ao tirar 6',
      exactFinish: 'Final exato', bounceFinish: 'Final com ricochete',
      botLevel: 'Nível do robô', easy: 'Fácil', normal: 'Normal', hard: 'Difícil',
      privateRoom: 'Sala privada (só convite)',
      seconds: '{n} s', timeUp: 'Tempo esgotado — movimento automático',
      threeSixes: '{color} tirou três 6 — vez perdida',
      ranOut: 'O tempo de {color} acabou',
      report: 'Denunciar', block: 'Bloquear', unblock: 'Desbloquear', invite: 'Convidar',
      streak: 'Sequência de {n} dias', connecting: 'Reconectando…',
      welcome: 'Bem-vindo à Arena', play: 'Jogar',
      nameHelp: 'Escolha um nome que outros jogadores verão. Sem registo.'
    },
    fr: {
      tagline: 'Lancez, courez et capturez votre chemin vers la maison — contre des amis, des inconnus ou l’ordinateur.',
      yourName: 'Votre nom', quickMatch: 'Partie rapide',
      quickHint: 'Entrez directement dans une partie avec des joueurs en attente.',
      createRoom: 'Créer un salon', roomNameOptional: 'Nom du salon (optionnel)',
      createHint: 'Partagez le lien d’invitation et jouez avec des amis.',
      vsComputer: 'Jouer contre l’ordinateur',
      vsHint: 'Trois rivaux informatiques, sans attente. Sans connexion.',
      liveRooms: 'Salons en direct', featured: 'Parties en direct à la une',
      noRooms: 'Aucun salon pour le moment. Créez-en un et partagez le lien — ou lancez une partie rapide.',
      noSignIn: 'Sans inscription. Gratuit.', or: 'ou',
      join: 'Rejoindre', watch: 'Regarder', waiting: 'En attente', playing: 'En cours',
      leave: 'Quitter', ready: 'Prêt', notReady: 'Pas prêt', startGame: 'Commencer la partie',
      roomCode: 'Code du salon', inviteLink: 'Lien d’invitation', copy: 'Copier', copied: 'Copié',
      roll: 'Lancer', rolled: 'Obtenu {n}', move: 'Bouger',
      yourTurn: 'À vous — lancez le dé', tapPiece: 'Touchez un pion brillant',
      youRolled: 'Vous avez obtenu {n}', noMoves: 'Aucun mouvement — le tour passe',
      isPlaying: '{name} joue', nameRolled: '{name} a obtenu {n}',
      wins: '{name} gagne', spectating: 'Spectateur', moves: 'Coups',
      settings: 'Réglages', howToPlay: 'Comment jouer', privacy: 'Confidentialité',
      fairPlay: 'Jeu équitable', language: 'Langue', sound: 'Son', volume: 'Volume',
      quality: 'Qualité', autoRotate: 'Caméra rotative', largeText: 'Grand texte',
      reducedMotion: 'Mouvement réduit', highContrast: 'Contraste élevé',
      fullscreen: 'Plein écran', share: 'Partager l’invitation', close: 'Fermer',
      chat: 'Discussion', send: 'Envoyer', typeMessage: 'Écrivez un message…',
      lobbyChat: 'Discussion du hall', friends: 'Amis', leaderboard: 'Classement',
      addFriend: 'Ajouter un ami', friendCode: 'Code ami', yourCode: 'Votre code ami',
      online: 'en ligne', offline: 'hors ligne', inGame: 'en partie',
      rejoin: 'Rejoindre une partie', rejoinTitle: 'Téléphone éteint ? Revenez facilement',
      rejoinHelp: 'Batterie vide ? Ouvrez ce lien sur n’importe quel téléphone pour retrouver votre place. Gardez-le privé — quiconque a le lien peut prendre votre place.',
      rejoinCode: 'Code de retour', copyRejoin: 'Copier le lien de retour',
      profile: 'Profil', level: 'Niveau', rating: 'Classement',
      gamesPlayed: 'Parties jouées', gamesWon: 'Parties gagnées', captures: 'Captures',
      rematch: 'Revanche', backToLobby: 'Retour au hall', shareResult: 'Partager le résultat',
      options: 'Options de partie', pieces: 'Pions par joueur', turnTime: 'Temps du tour',
      captureBonus: 'Tour bonus en capturant', sixBonus: 'Tour bonus sur un 6',
      exactFinish: 'Arrivée exacte', bounceFinish: 'Arrivée avec rebond',
      botLevel: 'Niveau du robot', easy: 'Facile', normal: 'Normal', hard: 'Difficile',
      privateRoom: 'Salon privé (invitation seulement)',
      seconds: '{n} s', timeUp: 'Temps écoulé — coup automatique',
      threeSixes: '{color} a fait trois 6 — tour perdu',
      ranOut: 'Le temps de {color} est écoulé',
      report: 'Signaler', block: 'Bloquer', unblock: 'Débloquer', invite: 'Inviter',
      streak: 'Série de {n} jours', connecting: 'Reconnexion…',
      welcome: 'Bienvenue dans l’Arène', play: 'Jouer',
      nameHelp: 'Choisissez un nom que les autres joueurs verront. Sans inscription.'
    }
  };

  var current = 'en';

  function detect() {
    try {
      var saved = window.localStorage.getItem('ludoLang');
      if (saved && STRINGS[saved]) return saved;
    } catch (e) { /* ignore */ }
    var nav = (typeof navigator !== 'undefined' && navigator.language) || 'en';
    var code = String(nav).slice(0, 2).toLowerCase();
    return STRINGS[code] ? code : 'en';
  }
  function setLang(code) {
    if (!STRINGS[code]) code = 'en';
    current = code;
    try { window.localStorage.setItem('ludoLang', code); } catch (e) { /* ignore */ }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = code;
      document.documentElement.dir = RTL_LANGS.indexOf(code) !== -1 ? 'rtl' : 'ltr';
    }
    return current;
  }
  function lang() { return current; }
  function t(key, vars) {
    var text = (STRINGS[current] && STRINGS[current][key]) || STRINGS.en[key] || key;
    if (vars) {
      Object.keys(vars).forEach(function (k) {
        text = text.replace('{' + k + '}', String(vars[k]));
      });
    }
    return text;
  }
  /** Apply data-i18n / data-i18n-placeholder attributes under rootEl. */
  function applyStatic(rootEl) {
    var scope = rootEl || document;
    scope.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    scope.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
    });
  }
  var COLOR_KEYS = { Red: 'Red', Green: 'Green', Yellow: 'Yellow', Blue: 'Blue' };
  /** Pattern-translate common server log templates. */
  function translateLog(line) {
    if (current === 'en' || typeof line !== 'string') return line;
    var m = line.match(/^(Red|Green|Yellow|Blue) rolled (\d)$/);
    if (m) return t('nameRolled', { name: m[1], n: m[2] });
    m = line.match(/^(Red|Green|Yellow|Blue) rolled three 6s/);
    if (m) return t('threeSixes', { color: m[1] });
    m = line.match(/^(Red|Green|Yellow|Blue) ran out of time/);
    if (m) return t('ranOut', { color: m[1] });
    m = line.match(/^(Red|Green|Yellow|Blue) won the game$/);
    if (m) return t('wins', { name: m[1] });
    return line; // names/captures etc. stay as written (limitation noted)
  }
  function formatNumber(n) {
    try {
      return Number(n).toLocaleString(current);
    } catch (e) {
      return String(n);
    }
  }

  return {
    LANGS: LANGS,
    RTL_LANGS: RTL_LANGS,
    STRINGS: STRINGS,
    detect: detect,
    setLang: setLang,
    lang: lang,
    t: t,
    applyStatic: applyStatic,
    translateLog: translateLog,
    formatNumber: formatNumber
  };
});
