'use strict';
// Independent acceptance fixture: the user's approved visible columns in order.
// Do not derive this from either runtime registry; the tests detect contract drift.
const groups={
  leads:{total:'Total Leads',assigned:'Assigned Leads',worked:'Worked Leads (Intake)',workedPct:'% Lead Worked',art:'ART % on New Leads',overdue:'Overdue',lost:'Not Interested'},
  calls:{calling:'Total Call',connected:'Answered',attemptCalls:'Not Answered'},
  meetings:{totalMeeting:'Total Meetings',done:'Done',attemptMeeting:'Attempt',company:'Company',outside:'Outside',video:'Video Meeting',scheduled:'Meeting Scheduled',meetClient:'Meet Client'},
  messages:{messageTotal:'Total Messages',whatsapp:'WhatsApp',sms:'SMS',email:'Email',catalogue:'Catalogue'},
  followups:{nextTasks:'Total Next Tasks',followupScheduled:'Follow-up Scheduled',openNext:'Pending Tasks',overdueTasks:'Overdue Tasks'},
  sales:{salesCount:'No. of Sales',salesValue:'Value of Sales (PKR)',targetQty:'Target Sales (No.)',targetValue:'Target Value (PKR)',targetQtyPct:'Target % (Sales)',targetValuePct:'Target % (Value)',targetAchieved:'Target Achieved'}
};
const labels=Object.assign({},...Object.values(groups));
const keys=Object.keys(labels);
const hidden=['eligiblePool','workedInception','initialCall','followupCall','unknownCall','unknownPurpose','meetingUnknownOutcome','meetingUnknownMode','messageReply','messageFail','messageOther','messageUnknownChannel','messageUnknownOutcome','callScheduled','messageScheduled','otherNext','won','averageSale'];
const titles={leads:'Leads',calls:'Calls',meetings:'Meetings',messages:'Messages',followups:'Follow-ups',sales:'Closed Won'};
const csvColumns=['Agent','Start date (PKT)','End date (PKT)','As of (UTC)',...Object.entries(groups).flatMap(([id,metrics])=>Object.entries(metrics).flatMap(([key,label])=>[`${titles[id]} / ${label} [${key}]`,`${key} availability`]))];
module.exports={groups,labels,keys,hidden,csvColumns};
