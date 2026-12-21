const seeds = [
  ['100401', 'Wakefit', 'CUSTOMER_NOT_REACHABLE', 'Mumbai', 'hinglish'],
  ['100402', 'Plum', 'ADDRESS_ISSUE', 'Bengaluru', 'en'],
  ['100403', 'boAt', 'COD_NOT_READY', 'Chennai', 'ta'],
  ['100404', 'Bewakoof', 'CUSTOMER_REFUSED', 'Delhi', 'hi'],
  ['100405', 'Mamaearth', 'FUTURE_DELIVERY_REQUESTED', 'Pune', 'en'],
  ['100406', 'Wakefit', 'ADDRESS_ISSUE', 'Lucknow', 'hinglish'],
  ['100407', 'Plum', 'CUSTOMER_NOT_REACHABLE', 'Hyderabad', 'en'],
  ['100408', 'boAt', 'CUSTOMER_NOT_REACHABLE', 'Patna', 'hi'],
  ['100409', 'Mamaearth', 'COD_NOT_READY', 'Coimbatore', 'ta']
];

export const demoShipments = seeds.map(([number, brand, reason_code, city, preferred_language]) => ({
  awb: 'DLV' + number, ndr_id: 'DEMO' + number, brand, reason_code, address: { city },
  customer: { preferred_language }, payment_mode: 'COD'
}));

export function demoServiceable(pincode) {
  return /^(?:110|226|302|400|411|500|560|600|641|800)\d{3}$/.test(pincode);
}

export class DemoTms {
  constructor() {
    this.writes = new Map();
  }
  serviceable(pin) { return demoServiceable(pin); }
  write(_shipment, job) {
    this.writes.set(job.key, job);
    return {};
  }
}
