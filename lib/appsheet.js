'use strict';
// AppSheet PREVIEW ONLY. This module builds the exact request the live version would send to the
// AppSheet API and stores it for display at /test-tools/appsheet. It contains no code that
// contacts AppSheet, and it never holds an AppSheet access key.

const SUGGESTED_TABLE = {
  name: 'DirectBookings',
  note: 'Suggested new table. Add it as a separate table so existing AppSheet data is untouched. Key = BookingID.',
  columns: [
    ['BookingID', 'Text (key)'], ['PaymentReference', 'Text'], ['Status', 'Enum: Held, Confirmed, Cancelled, Refund needed'],
    ['Channel', 'Text (always "Direct - swanprime.com")'], ['UnitOption', 'Enum: One-bedroom, Two-bedroom'],
    ['Adults', 'Number (16 and over)'], ['Children', 'Number (under 16)'], ['CheckIn', 'Date'], ['CheckOut', 'Date'], ['Nights', 'Number'],
    ['NightlyRate', 'Price'], ['StayTotal', 'Price'], ['Deposit', 'Price'], ['TotalPaid', 'Price'], ['Currency', 'Text'],
    ['GuestName', 'Text'], ['GuestEmail', 'Email'], ['GuestPhone', 'Phone'], ['PaymentMode', 'Text'],
    ['ConfirmedAt', 'DateTime'], ['IsTestRecord', 'Yes/No'],
  ],
};

class AppSheetRecorder {
  constructor(store, { appId, table }) {
    this.store = store;
    this.appId = appId || 'YOUR-APPSHEET-APP-ID';
    this.table = table || 'DirectBookings';
  }

  buildRow(b) {
    const p = b.pricing;
    return {
      BookingID: b.id,
      PaymentReference: b.confirmedReference,
      Status: 'Confirmed',
      Channel: 'Direct - swanprime.com',
      UnitOption: b.room === 'one' ? 'One-bedroom' : 'Two-bedroom',
      Adults: b.adults,
      Children: b.children,
      CheckIn: b.checkIn,
      CheckOut: b.checkOut,
      Nights: p.nightCount,
      NightlyRate: p.nightlyRate,
      StayTotal: p.subtotal,
      Deposit: p.deposit,
      TotalPaid: p.total,
      Currency: p.currency,
      GuestName: b.guest.name,
      GuestEmail: b.guest.email,
      GuestPhone: b.guest.phone,
      PaymentMode: b.paymentMode || 'Paystack TEST',
      ConfirmedAt: b.confirmedAt,
      IsTestRecord: true,
    };
  }

  // Stores what WOULD be sent. Does not send anything.
  record(b) {
    const preview = {
      bookingId: b.id,
      builtAt: new Date().toISOString(),
      dryRun: true,
      wouldSend: {
        method: 'POST',
        url: `https://api.appsheet.com/api/v2/apps/${this.appId}/tables/${encodeURIComponent(this.table)}/Action`,
        headers: { ApplicationAccessKey: '<kept server-side in the live version - not used here>', 'Content-Type': 'application/json' },
        body: {
          Action: 'Add',
          Properties: { Locale: 'en-GB', Timezone: 'W. Central Africa Standard Time' },
          Rows: [this.buildRow(b)],
        },
      },
    };
    this.store.state.appsheet.unshift(preview);
    if (this.store.state.appsheet.length > 100) this.store.state.appsheet.length = 100;
    this.store.save();
    return preview;
  }
}

module.exports = { AppSheetRecorder, SUGGESTED_TABLE };
