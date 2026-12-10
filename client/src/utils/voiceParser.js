/**
 * Tamil & Tanglish Voice Command Parser for Hands-Free Quick Collection
 * Examples:
 *  - "Murugan 500 cash"
 *  - "முருகன் 500 ரூபாய் ரொக்கம்"
 *  - "Selvam 1500 gpay"
 *  - "ஆயிரம் யுபிஐ கார்த்திக்"
 */

// Basic Tamil Unicode -> Latin phonetic transliteration for fuzzy matching against English/Tamil names
const TAMIL_VOWELS = {
  'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo',
  'எ': 'e', 'ஏ': 'ae', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'oo', 'ஔ': 'au',
};

const TAMIL_CONSONANTS = {
  'க': 'k', 'ங': 'ng', 'ச': 's', 'ஞ': 'nj', 'ட': 't', 'ண': 'n',
  'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r',
  'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n',
  'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h',
};

const TAMIL_VOWEL_SIGNS = {
  'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo',
  'ெ': 'e', 'ே': 'ae', 'ை': 'ai', 'ொ': 'o', 'ோ': 'oo', 'ௌ': 'au',
  '்': '',
};

export const transliterateTamilToLatin = (text = '') => {
  const chars = Array.from(String(text));
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (TAMIL_VOWELS[ch]) {
      out += TAMIL_VOWELS[ch];
    } else if (TAMIL_CONSONANTS[ch]) {
      const next = chars[i + 1];
      if (next && TAMIL_VOWEL_SIGNS[next] !== undefined) {
        out += TAMIL_CONSONANTS[ch] + TAMIL_VOWEL_SIGNS[next];
        i++;
      } else {
        out += TAMIL_CONSONANTS[ch] + 'a';
      }
    } else {
      out += ch;
    }
  }
  return out;
};

const normalizeForMatch = (str = '') => {
  const translit = /[\u0B80-\u0BFF]/.test(str) ? transliterateTamilToLatin(str) : str;
  return translit
    .toLowerCase()
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/sh/g, 's')
    .replace(/zh/g, 'l')
    .replace(/(.)\1+/g, '$1') // collapse double letters (aa -> a, kk -> k)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

const levenshtein = (a = '', b = '') => {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
};

const SPOKEN_NUMBER_PHRASES = [
  { pattern: /(?:^|\s)(five\s*thousand|ஐயாயிரம்|அஞ்சாயிரம்)(?=\s|$)/gi, value: 5000 },
  { pattern: /(?:^|\s)(two\s*thousand|ரெண்டாயிரம்|இரண்டாயிரம்)(?=\s|$)/gi, value: 2000 },
  { pattern: /(?:^|\s)(one\s*thousand|thousand|ஆயிரம்|ஓராயிரம்)(?=\s|$)/gi, value: 1000 },
  { pattern: /(?:^|\s)(five\s*hundred|ஐநூறு|அஞ்சு\s*நூறு|அய்நூறு)(?=\s|$)/gi, value: 500 },
  { pattern: /(?:^|\s)(four\s*hundred|நானூறு|நாலு\s*நூறு)(?=\s|$)/gi, value: 400 },
  { pattern: /(?:^|\s)(three\s*hundred|முன்னூறு|மூணு\s*நூறு)(?=\s|$)/gi, value: 300 },
  { pattern: /(?:^|\s)(two\s*hundred|இருநூறு|ரெண்டு\s*நூறு)(?=\s|$)/gi, value: 200 },
  { pattern: /(?:^|\s)(one\s*hundred|hundred|நூறு)(?=\s|$)/gi, value: 100 },
  { pattern: /(?:^|\s)(fifty|ஐம்பது|அம்பது)(?=\s|$)/gi, value: 50 },
];

const MODE_KEYWORDS = {
  upi: [
    'upi', 'gpay', 'g pay', 'google pay', 'phonepe', 'phone pe', 'paytm', 'qr', 'online', 'transfer',
    'யுபிஐ', 'ஜிபே', 'கூகுள் பே', 'போன்பே', 'ஆன்லைன்',
  ],
  cash: ['cash', 'hand', 'ரொக்கம்', 'பணம்', 'கை', 'கேஷ்'],
  cheque: ['cheque', 'check', 'காசோலை'],
};

const NOISE_WORDS = new Set([
  'rupees', 'rupee', 'rs', 'inr', 'paid', 'pay', 'collect', 'collected', 'amount', 'loan', 'emi',
  'ரூபாய்', 'ரூபா', 'வாங்கியாச்சு', 'கொடுத்தார்', 'தவணை', 'வசூல்', 'பணம்',
  ...MODE_KEYWORDS.upi,
  ...MODE_KEYWORDS.cash,
  ...MODE_KEYWORDS.cheque,
]);

export const parseVoiceCollectionCommand = (transcript = '', candidates = []) => {
  const raw = String(transcript || '').trim();
  if (!raw) {
    return { raw: '', amount: null, mode: null, nameQuery: '', matchedLoan: null, confidence: 0 };
  }

  let working = raw;

  // 1. Detect payment mode
  let mode = null;
  const lower = working.toLowerCase();
  for (const [m, words] of Object.entries(MODE_KEYWORDS)) {
    if (words.some((w) => lower.includes(w))) {
      mode = m;
      break;
    }
  }

  // 2. Preserve any loan/EMI code (e.g. LN-W26-1008) before extracting numeric amount
  let loanCodeHint = '';
  const loanCodeMatch = working.match(/\b(?:ln|emi)-[a-z0-9-]+\b/i);
  if (loanCodeMatch) {
    loanCodeHint = loanCodeMatch[0];
    working = working.replace(loanCodeMatch[0], ' ');
  }

  // 3. Extract numeric amount (supports "1,500", "500", or Tamil/English number phrases)
  let amount = null;
  const digitMatches = working.replace(/,/g, '').match(/\b\d{2,6}\b/g);
  if (digitMatches && digitMatches.length > 0) {
    // Pick the number that looks like an installment amount (usually >= 10)
    const nums = digitMatches.map(Number).filter((n) => Number.isFinite(n) && n >= 10);
    if (nums.length > 0) {
      amount = nums[0];
      working = working.replace(new RegExp(digitMatches[0], 'g'), ' ');
    }
  }

  if (!amount) {
    for (const item of SPOKEN_NUMBER_PHRASES) {
      if (item.pattern.test(working)) {
        amount = item.value;
        working = working.replace(item.pattern, ' ');
        break;
      }
    }
  }

  // 4. Clean remaining words to isolate customer name query
  const tokens = working
    .replace(/[,₹.]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && !NOISE_WORDS.has(t.toLowerCase()) && !/^\d+$/.test(t));

  const nameQuery = (tokens.join(' ').trim() || loanCodeHint).trim();
  const normQuery = normalizeForMatch(nameQuery);

  // 4. Fuzzy match against candidates (loans / EMI accounts)
  let matchedLoan = null;
  let bestScore = 0;

  if (normQuery && Array.isArray(candidates) && candidates.length > 0) {
    const queryWords = normQuery.split(' ').filter((w) => w.length >= 2);

    for (const loan of candidates) {
      const custName = loan.customerId?.name || loan.customerName || '';
      const loanNo = loan.loanNo || loan.emiNo || '';
      const area = loan.customerArea || loan.customerId?.area || '';
      const hayNorm = normalizeForMatch(`${custName} ${area}`);
      const hayWords = hayNorm.split(' ').filter(Boolean);

      let score = 0;
      if (!hayNorm) continue;

      if (hayNorm === normQuery) {
        score = 1;
      } else if (hayNorm.includes(normQuery)) {
        score = 0.92;
      } else if (loanNo && normQuery.replace(/\s+/g, '') === loanNo.toLowerCase().replace(/[^a-z0-9]/g, '')) {
        score = 0.95;
      } else {
        let wordMatches = 0;
        for (const qw of queryWords) {
          let bestW = 0;
          for (const hw of hayWords) {
            if (hw.startsWith(qw) || qw.startsWith(hw)) {
              bestW = Math.max(bestW, 0.88);
            } else {
              const dist = levenshtein(qw, hw);
              const maxLen = Math.max(qw.length, hw.length);
              const sim = maxLen > 0 ? 1 - dist / maxLen : 0;
              if (sim >= 0.6) bestW = Math.max(bestW, sim);
            }
          }
          wordMatches += bestW;
        }
        score = queryWords.length > 0 ? wordMatches / queryWords.length : 0;
      }

      if (score > bestScore && score >= 0.55) {
        bestScore = score;
        matchedLoan = loan;
      }
    }
  }

  return {
    raw,
    amount,
    mode,
    nameQuery,
    matchedLoan,
    confidence: Math.round(bestScore * 100),
  };
};
