(function () {
  const callOutcomes = ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', 'Not Interested', 'Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected'];
  const messageOutcomes = ['Sent', 'Delivered', 'Read', 'Opened', 'Customer replied', 'No reply', 'Failed', 'Delivery failed', 'Bounced', 'Sent/shared', 'Customer requested details', 'Not delivered'];

  window.AureumFollowUpConstants = {
    timezone: 'Asia/Karachi',
    types: ['Call', 'Meeting', 'Message', 'Closed Won'],
    // New writes use the normalized v2 labels. legacyValues keep old reminders
    // and history readable while the API canonicalizes them to the v2 model.
    taskTypes: [
      { label: 'Call', legacyValue: 'Call', legacyValues: ['Call', 'Phone call', 'Phone Call'], subtypes: ['Answered', 'Not answered'], outcomes: callOutcomes },
      { label: 'Meeting', legacyValue: 'Meeting', legacyValues: ['Meeting', 'Arrange meeting', 'Meet client', 'Follow-up', 'Follow-ups', 'General Follow-up', 'Payment Plan Follow-up', 'Booking Follow-up', 'Site Visit', 'Site Visit Reminder', 'Outdoor visit', 'Company/site visit'], subtypes: ['Company', 'Outside', 'Video Meeting', 'Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested Client'], outcomes: ['Done', 'Attempt', 'Not Interested'] },
      { label: 'Message', legacyValue: 'WhatsApp', legacyValues: ['Message', 'WhatsApp', 'SMS', 'Email', 'Catalogue', 'Catalogue sent'], subtypes: ['WhatsApp', 'SMS', 'Email', 'Catalogue'], channels: ['WhatsApp', 'SMS', 'Email', 'Catalogue'], outcomes: messageOutcomes },
      { label: 'Closed Won', legacyValue: 'Closed Won', legacyValues: ['Closed Won'], subtypes: ['Closed Won'], outcomes: ['Won'] }
    ],
    recentTaskTypes: ['Call', 'Meeting', 'Message', 'Closed Won'],
    nextTaskTypes: ['Call', 'Meeting', 'Message'],
    meetingRecentSubtypes: ['Company', 'Outside', 'Video Meeting'],
    meetingNextSubtypes: ['Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested Client'],
    meetingEvidenceRequired: ['Outside', 'Video Meeting'],
    // Priority order: the hottest opportunities are intentionally first.
    temperatures: ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold'],
    overdueTaskTypes: ['Meeting', 'Call', 'Message'],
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
