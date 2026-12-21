// States, their language, and how Agmarknet spells them.
'use strict';

const LANGUAGES = {
  en: { name: 'English', native: 'English' },
  hi: { name: 'Hindi', native: 'हिन्दी' },
  mr: { name: 'Marathi', native: 'मराठी' },
  te: { name: 'Telugu', native: 'తెలుగు' },
  kn: { name: 'Kannada', native: 'ಕನ್ನಡ' },
  gu: { name: 'Gujarati', native: 'ગુજરાતી' },
  ta: { name: 'Tamil', native: 'தமிழ்' },
  bn: { name: 'Bengali', native: 'বাংলা' },
  pa: { name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  or: { name: 'Odia', native: 'ଓଡ଼ିଆ' },
  ml: { name: 'Malayalam', native: 'മലയാളം' },
  as: { name: 'Assamese', native: 'অসমীয়া' },
  kok: { name: 'Konkani', native: 'कोंकणी' },
};

// name: shown to the farmer; lang: default language; agmark: spellings in Agmarknet
const STATES = [
  ['Andhra Pradesh', 'te'], ['Arunachal Pradesh', 'en'], ['Assam', 'as'], ['Bihar', 'hi'],
  ['Chhattisgarh', 'hi', ['Chattisgarh']], ['Goa', 'kok'], ['Gujarat', 'gu'], ['Haryana', 'hi'],
  ['Himachal Pradesh', 'hi'], ['Jharkhand', 'hi'], ['Karnataka', 'kn'], ['Kerala', 'ml'],
  ['Madhya Pradesh', 'hi'], ['Maharashtra', 'mr'], ['Manipur', 'en'], ['Meghalaya', 'en'],
  ['Mizoram', 'en'], ['Nagaland', 'en'], ['Odisha', 'or'], ['Punjab', 'pa'], ['Rajasthan', 'hi'],
  ['Sikkim', 'en'], ['Tamil Nadu', 'ta'], ['Telangana', 'te'], ['Tripura', 'bn'],
  ['Uttar Pradesh', 'hi'], ['Uttarakhand', 'hi', ['Uttarakhand', 'Uttrakhand']], ['West Bengal', 'bn'],
  ['Delhi', 'hi', ['NCT of Delhi']], ['Jammu and Kashmir', 'en'], ['Chandigarh', 'hi'], ['Puducherry', 'ta', ['Pondicherry', 'Puducherry']],
].map(([name, lang, agmark]) => ({ name, lang, agmark: agmark || [name] }));

// Neighbouring states, for farmers near a border (onion states first).
const NEIGHBOURS = {
  'Andhra Pradesh': ['Telangana', 'Karnataka', 'Tamil Nadu'],
  Telangana: ['Andhra Pradesh', 'Maharashtra', 'Karnataka'],
  Karnataka: ['Maharashtra', 'Andhra Pradesh', 'Telangana', 'Tamil Nadu'],
  Maharashtra: ['Gujarat', 'Madhya Pradesh', 'Karnataka', 'Telangana'],
  Gujarat: ['Maharashtra', 'Rajasthan', 'Madhya Pradesh'],
  'Madhya Pradesh': ['Maharashtra', 'Rajasthan', 'Uttar Pradesh', 'Gujarat'],
  Rajasthan: ['Madhya Pradesh', 'Gujarat', 'Haryana', 'Uttar Pradesh'],
  'Tamil Nadu': ['Karnataka', 'Andhra Pradesh', 'Kerala'],
  Kerala: ['Tamil Nadu', 'Karnataka'],
  'Uttar Pradesh': ['Madhya Pradesh', 'Bihar', 'Haryana', 'Rajasthan', 'Delhi'],
  Bihar: ['Uttar Pradesh', 'Jharkhand', 'West Bengal'],
  'West Bengal': ['Odisha', 'Jharkhand', 'Bihar'],
  Odisha: ['West Bengal', 'Andhra Pradesh', 'Chhattisgarh', 'Jharkhand'],
  Chhattisgarh: ['Madhya Pradesh', 'Odisha', 'Maharashtra', 'Telangana'],
  Jharkhand: ['Bihar', 'West Bengal', 'Odisha', 'Chhattisgarh'],
  Haryana: ['Punjab', 'Delhi', 'Rajasthan', 'Uttar Pradesh'],
  Punjab: ['Haryana', 'Himachal Pradesh', 'Rajasthan'],
  Delhi: ['Haryana', 'Uttar Pradesh'],
  Goa: ['Maharashtra', 'Karnataka'],
};

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/** Finds a state by any spelling (form value, Agmarknet name, reverse-geocoder name). */
function findState(name) {
  const n = norm(name);
  if (!n) return null;
  return STATES.find((s) => norm(s.name) === n || s.agmark.some((a) => norm(a) === n))
    || (n === 'orissa' ? STATES.find((s) => s.name === 'Odisha') : null)
    || (n.includes('delhi') ? STATES.find((s) => s.name === 'Delhi') : null);
}

module.exports = { LANGUAGES, STATES, NEIGHBOURS, findState, norm };
