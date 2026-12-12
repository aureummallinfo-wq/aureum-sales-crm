(function () {
  window.AureumFollowUpConstants = {
    timezone: 'Asia/Karachi',
    types: ['Call', 'WhatsApp', 'Email', 'Payment Plan Follow-up', 'Booking Follow-up', 'Site Visit Reminder', 'General Follow-up'],
    // Canonical labels are a presentation contract. legacyValue/legacyValues
    // keep the current API and stored follow_up_type values compatible until
    // the backend taxonomy is fully migrated.
    taskTypes: [
      { label: 'Call', legacyValue: 'Call', legacyValues: ['Call', 'Phone call', 'Phone Call'], subtypes: ['Answered', 'Not answered'], outcomes: ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', 'Not Interested', 'Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected'] },
      { label: 'Message', legacyValue: 'WhatsApp', legacyValues: ['Message', 'WhatsApp', 'SMS', 'Email', 'Catalogue', 'Catalogue sent'], subtypes: ['WhatsApp', 'SMS', 'Email', 'Catalogue'], channels: ['WhatsApp', 'SMS', 'Email', 'Catalogue'], outcomes: ['Sent', 'Delivered', 'Read', 'Opened', 'Customer replied', 'No reply', 'Failed', 'Delivery failed', 'Bounced', 'Sent/shared', 'Customer requested details', 'Not delivered'] },
      { label: 'Arrange meeting', legacyValue: 'Booking Follow-up', legacyValues: ['Arrange meeting', 'Meeting', 'Booking Follow-up'], subtypes: ['Arrange meeting'], outcomes: ['Done', 'Attempt', 'Rescheduled', 'Cancelled'] },
      { label: 'Meet client', legacyValue: 'Site Visit Reminder', legacyValues: ['Meet client', 'Site Visit', 'Site Visit Reminder', 'Outdoor visit', 'Company/site visit'], subtypes: ['Meet client'], outcomes: ['Customer unavailable', 'Visit completed', 'Customer no-show', 'Not Interested'] },
      { label: 'Follow-ups', legacyValue: 'General Follow-up', legacyValues: ['Follow-ups', 'Follow-up', 'General Follow-up', 'Payment Plan Follow-up'], subtypes: ['Follow-ups'], outcomes: ['Contacted', 'Needs more details', 'Asked to call later', 'Rescheduled'] }
    ],
    overdueTaskTypes: ['Arrange meeting', 'Meet client', 'Follow-ups'],
    noteTemplates: {
      WhatsApp: 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks:',
      SMS: 'SMS was sent to the customer via SMS.\nSales Remarks:',
      Email: 'Email was sent to the customer.\nSales Remarks:',
      Catalogue: 'Catalogue was shared with the customer.\nSales Remarks:'
    },
    priorities: ['High', 'Medium', 'Low'],
    statuses: ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'],
    dateFilters: [['all', 'All dates'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['tomorrow', 'Tomorrow'], ['overdue', 'Overdue'], ['custom', 'Custom range']]
  };
}());
