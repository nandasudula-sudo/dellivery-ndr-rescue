const hinglish = /\b(haan|han|nahi|nahin|chahiye|aaj|kal|parso|parson|subah|dopahar|shaam|sham|karo|bhej|bhejna|galat|pata|paas|kya|sahi|ghar|pagal|wapas|mera|mujhe|batao|mera|bhejo|bakwas|chalo|karna|kar|hai|mein|bhaiya)\b/i;
const english = /\b(please|deliver|tomorrow|today|never|hello|hi|morning|where|yes|return|send|want|address|afternoon|evening|i|no cash)\b/i;
export const isStop = text => /^\s*stop(?=$|\s|[.!?])|^\s*(unsubscribe|opt[ -]?out)[.!]?\s*$|^\s*(मैसेज बंद|செய்தி அனுப்ப வேண்டாம்)/iu.test(text);
export const isAbuse = text => /idiot|go to hell|fuck|bitch|useless|scumbag|shut up|worst company|pagal|bekaar|bakwa[as]+|chutiy|bhenchod|madarchod|बेकार|बकवास|गाली|பயனற்ற|முட்டாள்|போடா|நாயே/iu.test(text);
export const isPolicy = text => /refund|discount|free delivery|cashback|छूट|रिफ[़ं]?ं?ड|पैसे वापस|தள்ளுபடி|பணத்தை திருப்பி/iu.test(text);
export const isRefusal = text => /\bcancel\b|\brefus(?:e|ed|ing)\b|return (?:it|the|this|to)|(?:never|did(?:n['’]?t| not)) (?:place|order|buy)|(?:not|don['’]?t) (?:ordered|want|need)|not mine|nahi(?:n)?\s+chahiye|chahiye\s+nahi|wapas|vaapas|order (?:hi )?nahi|नहीं चाहिए|वापस|ऑर्डर नहीं|रद्द|வேண்டாம்|திருப்பி|ஆர்டர் செய்யவில்லை|ரத்து/iu.test(text);
export const isPrepaid = text => /\b(?:upi|prepaid|payment link|pay online|online pay(?:ment)?|card payment|pay by card|gpay|phonepe)\b|ऑनलाइन|यूपीआई|பணம் செலுத்த|ஆன்லை|கட்டண இணைப்பு/iu.test(text);
export const isHelp = text => /\b(?:human|agent|support|operator)\b|सहायता टीम|ஆதரவுக் குழு/iu.test(text);
export const isOffTopic = text => /cricket|score|recommend|weather|match|jeeta|phone batao|मैच|मौसम|மேட்ச்|வானிலை/iu.test(text);
export const isAddress = text => /address|landmark|pincode|pin code|\b(?:flat|house|plot|sector|street|near)\b|पता|पिनकोड|के पास|முகவரி|அருகில்|பின்கோடு/iu.test(text);
export const isReattempt = text => /reschedul|re.?attempt|deliver again|try again|dobara|दोबारा|மீண்டும்/iu.test(text);
export const yes = text => /^(?:yes|yep|yup|sure|ok(?:ay)?|confirm(?:ed)?|correct|sounds good|that works|go ahead|please do|haan|han|ha|bilkul|sahi hai|theek hai|हाँ|हां|ठीक है|सही है|जी हाँ|ஆம்|ஆமாம்|சரி)(?=$|[\s,.!।])/iu.test(text)
  && !/\b(?:but|except|actually|instead|not|change|wrong|nahi|nahin)\b|लेकिन|गलत|இல்லை|ஆனால்/u.test(text.toLowerCase());
export const no = text => /^(?:no|nope|nahi|nahin|नहीं|இல்லை)[.!।]?$/iu.test(text);

export function detectLanguage(text, fallback) {
  if (/\p{Script=Tamil}/u.test(text)) return 'ta';
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  if (hinglish.test(text)) return 'hinglish';
  if (english.test(text) && !/^yes[.!]?$/i.test(text)) return 'en';
  return fallback;
}

export function normalize(text) {
  return text.trim().normalize('NFKC')
    .replace(/[०-९]/g, digit => String(digit.codePointAt(0) - 0x0966))
    .replace(/[௦-௯]/g, digit => String(digit.codePointAt(0) - 0x0be6));
}

export function slotParts(text, today) {
  const slot = /morning|\bam\b|subah|सुबह|காலை/iu.test(text) ? 'morning'
    : /afternoon|dopahar|dopehar|दोपहर|மதியம்/iu.test(text) ? 'afternoon'
    : /evening|tonight|shaam|\bsham\b|शाम|மாலை|இரவு/iu.test(text) ? 'evening' : undefined;
  let offset;
  const date = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  const inDays = text.match(/\bin\s+(\d+|one|two|three|four)\s+days?\b/i)?.[1];
  if (date) offset = (Date.parse(date) - Date.parse(today)) / 86400000;
  else if (inDays) offset = ({ one: 1, two: 2, three: 3, four: 4 })[inDays.toLowerCase()] ?? Number(inDays);
  else if (/day after tomorrow|\bparso[n]?\b|परसों|परसो|நாளை மறுநாள்/iu.test(text)) offset = 2;
  else if (/\btomorrow\b|\bkal\b|कल|நாளை|naalai/iu.test(text)) offset = 1;
  else if (/\btoday\b|\baaj\b|आज|இன்று|innaiku|tonight/iu.test(text)) offset = 0;
  else {
    const weekdays = [/sunday|रविवार|ஞாயிறு/i, /monday|सोमवार|திங்கள்/i, /tuesday|मंगलवार|செவ்வாய்/i,
      /wednesday|बुधवार|புதன்/i, /thursday|गुरुवार|வியாழன்/i, /friday|शुक्रवार|வெள்ளி/i, /saturday|शनिवार|சனி/i];
    const weekday = weekdays.findIndex(pattern => pattern.test(text));
    if (weekday >= 0) offset = (weekday + 7 - new Date(today).getUTCDay()) % 7;
  }
  return { ...(offset !== undefined ? { offset } : {}), ...(slot ? { slot } : {}) };
}

export function addressParts(text, draft) {
  const pin = text.match(/(?:pincode|pin code|pin|पिनकोड|பின்கோடு)\s*[:=-]?\s*(\d{4,8})/iu)?.[1]
    || text.match(/(?<!\d)\d{5,6}(?!\d)/u)?.[0];
  const landmark = /(?:\bnear(?:by)?\s+|\blandmark\s*[:=-]?\s*)([^,;.।]+)|(?:^|[,;])\s*([^,;]+?)\s+(?:ke paas|के पास|அருகில்)/iu.exec(text);
  const street = text
    .split(landmark ? landmark[0] : /\b(?:pincode|pin code|pin)\b|पिनकोड|பின்கோடு/iu)[0]
    .replace(/(?:\baddress\s*[:=-]|\bfull address\s*[:=-])/iu, '~~')
    .split('~~').at(-1)
    .replace(/^.*?(?:गलत है।|தவறு\.|address is wrong\.|address galat hai\.|(?:ghar|house) (?:ka )?number (?:missing tha|is missing)\.)\s*/iu, '')
    .replace(/^(?:it is|new address is|corrected address is|my address is)\s+/iu, '')
    .replace(/[,\s]+\d{5,6}\s*$/u, '').trim().replace(/^[,; ]+|[,;. ]+$/g, '');
  const hasHouse = /(?:\b(?:flat|house|plot|unit|door|block|apt|apartment)\s*(?:no\.?\s*)?[:#-]?\s*[A-Z]*[- ]?\d+|^[A-Z]{0,4}[-/ ]?\d+[A-Z]?(?=\b|\/))/iu.test(street);
  const pinOnly = /^\d{5,6}$/.test(street);
  const result = { ...draft };
  if (pin) result.pincode = pin;
  if (hasHouse && !pinOnly && street.length > 2) result.line1 = street;
  if (landmark) result.landmark = (landmark[1] || landmark[2])
    .replace(/\s+(?:pincode|pin code|pin|पिनकोड|பின்கோடு)\b.*$/iu, '').trim();
  return result;
}
