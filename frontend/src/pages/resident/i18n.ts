// Resident UI strings. Translations are machine-assisted drafts and MUST be reviewed
// by native speakers before field use.
export type Lang = 'en' | 'hi' | 'kn' | 'ta'

export const LANGS: { code: Lang; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'kn', label: 'ಕನ್ನಡ' },
  { code: 'ta', label: 'தமிழ்' },
]

type Dict = {
  title: string
  expected: string
  noSchedule: string
  question: string
  came: string
  low: string
  none: string
  tapTime: string
  skip: string
  thanks: string
  already: string
  queued: string
  neighbours: (n: number) => string
  privacy: string
  unknown: string
  tooMany: string
  demo: string
  demoReal: string
  failed: string
  retry: string
}

export const T: Record<Lang, Dict> = {
  en: {
    title: 'Water supply today',
    expected: 'Expected supply',
    noSchedule: 'Supply time not published yet',
    question: 'Did water come to your tap today?',
    came: 'Water came',
    low: 'Low pressure',
    none: 'No water',
    tapTime: 'About when did it come?',
    skip: 'Send without time',
    thanks: 'Thank you! Your report was recorded.',
    already: 'You already reported today. It is counted once.',
    queued: 'No network. Saved — it will be sent automatically.',
    neighbours: (n) => (n === 1 ? '1 household reported today' : `${n} households reported today`),
    privacy: 'No login. We do not collect your name or phone number.',
    unknown: 'This street code was not found. Please check the QR code or SMS link.',
    tooMany: 'Too many attempts. Please try again in a minute.',
    demo: 'Demo network — synthetic data',
    demoReal: 'Demo on real streets — supply times are simulated, not official',
    failed: 'Could not send. Please try again.',
    retry: 'Try again',
  },
  hi: {
    title: 'आज की जल आपूर्ति',
    expected: 'अपेक्षित समय',
    noSchedule: 'आपूर्ति का समय अभी घोषित नहीं हुआ',
    question: 'क्या आज आपके नल में पानी आया?',
    came: 'पानी आया',
    low: 'धीमा पानी',
    none: 'पानी नहीं आया',
    tapTime: 'पानी लगभग कब आया?',
    skip: 'बिना समय भेजें',
    thanks: 'धन्यवाद! आपकी सूचना दर्ज हो गई।',
    already: 'आप आज पहले ही बता चुके हैं। इसे एक ही बार गिना जाएगा।',
    queued: 'नेटवर्क नहीं है। सहेज लिया गया — अपने आप भेज दिया जाएगा।',
    neighbours: (n) => `आज ${n} घरों ने बताया`,
    privacy: 'कोई लॉगिन नहीं। हम आपका नाम या फ़ोन नंबर नहीं लेते।',
    unknown: 'यह गली कोड नहीं मिला। कृपया QR कोड या SMS लिंक जाँचें।',
    tooMany: 'बहुत अधिक प्रयास। कृपया एक मिनट बाद फिर कोशिश करें।',
    demo: 'डेमो नेटवर्क — कृत्रिम डेटा',
    demoReal: 'असली गलियों पर डेमो — आपूर्ति समय अनुमानित हैं, आधिकारिक नहीं',
    failed: 'भेजा नहीं जा सका। कृपया फिर कोशिश करें।',
    retry: 'फिर कोशिश करें',
  },
  kn: {
    title: 'ಇಂದಿನ ನೀರು ಸರಬರಾಜು',
    expected: 'ನಿರೀಕ್ಷಿತ ಸಮಯ',
    noSchedule: 'ಸರಬರಾಜು ಸಮಯ ಇನ್ನೂ ಪ್ರಕಟವಾಗಿಲ್ಲ',
    question: 'ಇಂದು ನಿಮ್ಮ ನಲ್ಲಿಯಲ್ಲಿ ನೀರು ಬಂತೇ?',
    came: 'ನೀರು ಬಂತು',
    low: 'ಕಡಿಮೆ ಒತ್ತಡ',
    none: 'ನೀರು ಬಂದಿಲ್ಲ',
    tapTime: 'ಸುಮಾರು ಯಾವಾಗ ಬಂತು?',
    skip: 'ಸಮಯವಿಲ್ಲದೆ ಕಳುಹಿಸಿ',
    thanks: 'ಧನ್ಯವಾದಗಳು! ನಿಮ್ಮ ವರದಿ ದಾಖಲಾಗಿದೆ.',
    already: 'ನೀವು ಇಂದು ಈಗಾಗಲೇ ವರದಿ ಮಾಡಿದ್ದೀರಿ. ಇದನ್ನು ಒಮ್ಮೆ ಮಾತ್ರ ಎಣಿಸಲಾಗುತ್ತದೆ.',
    queued: 'ನೆಟ್‌ವರ್ಕ್ ಇಲ್ಲ. ಉಳಿಸಲಾಗಿದೆ — ತಾನಾಗಿಯೇ ಕಳುಹಿಸಲಾಗುತ್ತದೆ.',
    neighbours: (n) => `ಇಂದು ${n} ಮನೆಗಳು ವರದಿ ಮಾಡಿವೆ`,
    privacy: 'ಲಾಗಿನ್ ಇಲ್ಲ. ನಿಮ್ಮ ಹೆಸರು ಅಥವಾ ಫೋನ್ ಸಂಖ್ಯೆಯನ್ನು ನಾವು ಸಂಗ್ರಹಿಸುವುದಿಲ್ಲ.',
    unknown: 'ಈ ಬೀದಿ ಕೋಡ್ ಸಿಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು QR ಕೋಡ್ ಅಥವಾ SMS ಲಿಂಕ್ ಪರಿಶೀಲಿಸಿ.',
    tooMany: 'ಹಲವು ಪ್ರಯತ್ನಗಳು. ದಯವಿಟ್ಟು ಒಂದು ನಿಮಿಷದ ನಂತರ ಪ್ರಯತ್ನಿಸಿ.',
    demo: 'ಡೆಮೊ ಜಾಲ — ಕೃತಕ ದತ್ತಾಂಶ',
    demoReal: 'ನಿಜವಾದ ಬೀದಿಗಳ ಮೇಲೆ ಡೆಮೊ — ಪೂರೈಕೆ ಸಮಯಗಳು ಅನುಕರಿಸಿದವು, ಅಧಿಕೃತವಲ್ಲ',
    failed: 'ಕಳುಹಿಸಲಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
    retry: 'ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ',
  },
  ta: {
    title: 'இன்றைய குடிநீர் விநியோகம்',
    expected: 'எதிர்பார்க்கும் நேரம்',
    noSchedule: 'விநியோக நேரம் இன்னும் அறிவிக்கப்படவில்லை',
    question: 'இன்று உங்கள் குழாயில் தண்ணீர் வந்ததா?',
    came: 'தண்ணீர் வந்தது',
    low: 'குறைந்த அழுத்தம்',
    none: 'தண்ணீர் வரவில்லை',
    tapTime: 'சுமார் எப்போது வந்தது?',
    skip: 'நேரம் இல்லாமல் அனுப்பு',
    thanks: 'நன்றி! உங்கள் தகவல் பதிவு செய்யப்பட்டது.',
    already: 'இன்று ஏற்கனவே தெரிவித்துள்ளீர்கள். ஒருமுறை மட்டுமே கணக்கிடப்படும்.',
    queued: 'இணையம் இல்லை. சேமிக்கப்பட்டது — தானாக அனுப்பப்படும்.',
    neighbours: (n) => `இன்று ${n} வீடுகள் தெரிவித்துள்ளன`,
    privacy: 'உள்நுழைவு தேவையில்லை. உங்கள் பெயர் அல்லது தொலைபேசி எண்ணை நாங்கள் சேகரிப்பதில்லை.',
    unknown: 'இந்தத் தெரு குறியீடு கிடைக்கவில்லை. QR குறியீடு அல்லது SMS இணைப்பைச் சரிபார்க்கவும்.',
    tooMany: 'அதிக முயற்சிகள். ஒரு நிமிடம் கழித்து மீண்டும் முயலவும்.',
    demo: 'மாதிரி வலையமைப்பு — செயற்கைத் தரவு',
    demoReal: 'உண்மையான தெருக்களில் மாதிரி — விநியோக நேரங்கள் உருவகப்படுத்தப்பட்டவை, அதிகாரப்பூர்வமானவை அல்ல',
    failed: 'அனுப்ப முடியவில்லை. மீண்டும் முயலவும்.',
    retry: 'மீண்டும் முயல்க',
  },
}
