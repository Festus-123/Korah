/**
 * Festus Phillip – Job Application Tracker
 * Builds the 5-tab workbook:
 * 1. Dashboard
 * 2. Applications
 * 3. Follow-Up Tracker
 * 4. Application Analytics
 * 5. Settings
 */

function buildJobApplicationTracker() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const MAX_ROWS = 1000;

  // Color palette (clean light executive theme)
  const COLORS = {
    navy: '#1E293B',
    slate: '#334155',
    blue: '#2563EB',
    blueLight: '#DBEAFE',
    blueText: '#1E40AF',
    greenLight: '#DCFCE7',
    greenText: '#166534',
    amberLight: '#FEF3C7',
    amberText: '#92400E',
    redLight: '#FEE2E2',
    redText: '#991B1B',
    grayLight: '#F1F5F9',
    grayBorder: '#CBD5E1',
    white: '#FFFFFF',
    muted: '#64748B',
    purpleLight: '#EDE9FE',
    purpleText: '#5B21B6'
  };

  // Helper: get or create sheet cleanly
  function getOrCreateSheet(name) {
    let sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
    } else {
      sheet.clear();
      sheet.clearConditionalFormatRules();
      const charts = sheet.getCharts();
      charts.forEach(c => sheet.removeChart(c));
    }
    return sheet;
  }

  // Create sheets
  const dashboardSheet = getOrCreateSheet('Dashboard');
  const appsSheet = getOrCreateSheet('Applications');
  const followUpSheet = getOrCreateSheet('Follow-Up Tracker');
  const analyticsSheet = getOrCreateSheet('Application Analytics');
  const settingsSheet = getOrCreateSheet('Settings');

  // Reorder tabs
  const order = ['Dashboard', 'Applications', 'Follow-Up Tracker', 'Application Analytics', 'Settings'];
  order.forEach((name, idx) => {
    ss.setActiveSheet(ss.getSheetByName(name));
    ss.moveActiveSheet(idx + 1);
  });

  // Remove default "Sheet1" if it still exists
  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 5) {
    ss.deleteSheet(defaultSheet);
  }

  // =========================================================================
  // 1. SETTINGS TAB
  // =========================================================================
  const settingsData = {
    'Job Category': ['Frontend', 'Full-Stack', 'Backend', 'QA'],
    'Application Source': ['LinkedIn', 'X (Twitter)', 'Facebook', 'Company Website', 'Job Board', 'Referral', 'Recruiter', 'Other'],
    'Employment Type': ['Full-time', 'Part-time', 'Internship', 'Contract', 'Freelance'],
    'Work Arrangement': ['Remote', 'Hybrid', 'On-site'],
    'Currency': ['NGN', 'USD', 'GBP', 'EUR', 'Other'],
    'Experience Level': ['Internship', 'Entry-level', 'Junior', 'Associate', 'Other'],
    'Application Method': ['Email', 'Company Portal', 'LinkedIn', 'Referral', 'Other'],
    'Application Status': ['Interested', 'To Apply', 'Applied', 'Acknowledged', 'Screening', 'Interview', 'Assessment', 'Offer', 'Rejected', 'Withdrawn', 'No Response', 'On Hold'],
    'Application Result': ['Pending', 'Successful', 'Unsuccessful', 'Withdrawn'],
    'CV Version': ['Full-Stack', 'Frontend', 'Backend', 'QA', 'Custom'],
    'Next Action': ['Submit Application', 'Follow Up', 'Prepare for Interview', 'Complete Assessment', 'Respond to Recruiter', 'Review Offer', 'None'],
    'Active Statuses': ['Applied', 'Acknowledged', 'Screening', 'Interview', 'Assessment', 'On Hold']
  };

  const settingsHeaders = Object.keys(settingsData);
  settingsSheet.getRange(1, 1, 1, settingsHeaders.length)
    .setValues([settingsHeaders])
    .setBackground(COLORS.navy)
    .setFontColor(COLORS.white)
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  settingsHeaders.forEach((header, colIdx) => {
    const items = settingsData[header].map(v => [v]);
    settingsSheet.getRange(2, colIdx + 1, items.length, 1).setValues(items);
    settingsSheet.setColumnWidth(colIdx + 1, 155);
  });
  settingsSheet.setFrozenRows(1);
  settingsSheet.setHiddenGridlines(true);

  // =========================================================================
  // 2. APPLICATIONS TAB
  // =========================================================================
  const appHeaders = [
    'Application ID',       // A
    'Company Name',         // B
    'Job Title',            // C
    'Job Category',         // D
    'Job Description URL',  // E
    'Company Website',      // F
    'Application Source',   // G
    'Employment Type',      // H
    'Work Arrangement',     // I
    'Job Location',         // J
    'Salary',               // K
    'Currency',             // L
    'Experience Level',     // M
    'CV Version',           // N
    'Application Date',     // O
    'Application Method',   // P
    'Application Status',   // Q
    'Response Date',        // R
    'Interview Date',       // S
    'Assessment Date',      // T
    'Follow-up Date',       // U
    'Last Contact Date',    // V
    'Next Action',          // W
    'Contact Person',       // X
    'Contact Email',        // Y
    'Notes',                // Z
    'Application Result',   // AA
    'Days Since Applied',   // AB
    'Days Until Follow-up'  // AC
  ];

  // Ensure enough rows exist
  if (appsSheet.getMaxRows() < MAX_ROWS) {
    appsSheet.insertRowsAfter(appsSheet.getMaxRows(), MAX_ROWS - appsSheet.getMaxRows());
  }

  appsSheet.getRange(1, 1, 1, appHeaders.length)
    .setValues([appHeaders])
    .setBackground(COLORS.navy)
    .setFontColor(COLORS.white)
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setWrap(true);
  appsSheet.setRowHeight(1, 36);
  appsSheet.setFrozenRows(1);

  // Column widths
  const colWidths = [
    115, 170, 190, 120, 180, 160, 145, 125, 130, 140,
    110, 85, 125, 110, 120, 135, 135, 120, 120, 125,
    120, 125, 165, 145, 190, 220, 125, 125, 135
  ];
  colWidths.forEach((w, i) => appsSheet.setColumnWidth(i + 1, w));

  // Auto-extending formulas for rows 2..MAX_ROWS
  const idFormulas = [];
  const daysAppliedFormulas = [];
  const daysFollowUpFormulas = [];
  for (let r = 2; r <= MAX_ROWS; r++) {
    idFormulas.push([`=IF(B${r}="","","APP-"&TEXT(ROW()-1,"0000"))`]);
    daysAppliedFormulas.push([`=IF(O${r}="","",IF(TODAY()>=O${r},TODAY()-O${r},0))`]);
    daysFollowUpFormulas.push([`=IF(U${r}="","",U${r}-TODAY())`]);
  }
  appsSheet.getRange(2, 1, MAX_ROWS - 1, 1).setFormulas(idFormulas);
  appsSheet.getRange(2, 28, MAX_ROWS - 1, 1).setFormulas(daysAppliedFormulas);
  appsSheet.getRange(2, 29, MAX_ROWS - 1, 1).setFormulas(daysFollowUpFormulas);

  // Number & Date formatting
  appsSheet.getRange(2, 11, MAX_ROWS - 1, 1).setNumberFormat('#,##0.00'); // Salary
  [15, 18, 19, 20, 21, 22].forEach(col => {
    appsSheet.getRange(2, col, MAX_ROWS - 1, 1).setNumberFormat('yyyy-mm-dd');
  });
  appsSheet.getRange(2, 28, MAX_ROWS - 1, 2).setNumberFormat('0');
  appsSheet.getRange(2, 1, MAX_ROWS - 1, appHeaders.length).setVerticalAlignment('middle');

  // Filter
  appsSheet.getRange(1, 1, MAX_ROWS, appHeaders.length).createFilter();

  // Data validation dropdowns referencing Settings
  function applyDropdown(appCol, settingsCol, lastRow) {
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(settingsSheet.getRange(2, settingsCol, lastRow - 1, 1), true)
      .setAllowInvalid(false)
      .build();
    appsSheet.getRange(2, appCol, MAX_ROWS - 1, 1).setDataValidation(rule);
  }
  applyDropdown(4, 1, 5);    // Job Category -> Settings A
  applyDropdown(7, 2, 9);    // Application Source -> Settings B
  applyDropdown(8, 3, 6);    // Employment Type -> Settings C
  applyDropdown(9, 4, 4);    // Work Arrangement -> Settings D
  applyDropdown(12, 5, 6);   // Currency -> Settings E
  applyDropdown(13, 6, 6);   // Experience Level -> Settings F
  applyDropdown(16, 7, 6);   // Application Method -> Settings G
  applyDropdown(17, 8, 13);  // Application Status -> Settings H
  applyDropdown(27, 9, 5);   // Application Result -> Settings I
  applyDropdown(14, 10, 6);  // CV Version -> Settings J
  applyDropdown(23, 11, 8);  // Next Action -> Settings K

  // Conditional Formatting on Applications
  const cfRules = [];
  const statusRange = appsSheet.getRange(2, 17, MAX_ROWS - 1, 1);
  const resultRange = appsSheet.getRange(2, 27, MAX_ROWS - 1, 1);
  const followUpDaysRange = appsSheet.getRange(2, 29, MAX_ROWS - 1, 1);

  // Status rules
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Offer')
    .setBackground(COLORS.greenLight).setFontColor(COLORS.greenText)
    .setRanges([statusRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Rejected')
    .setBackground(COLORS.redLight).setFontColor(COLORS.redText)
    .setRanges([statusRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Interview')
    .setBackground(COLORS.purpleLight).setFontColor(COLORS.purpleText)
    .setRanges([statusRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Assessment')
    .setBackground(COLORS.amberLight).setFontColor(COLORS.amberText)
    .setRanges([statusRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Applied')
    .setBackground(COLORS.blueLight).setFontColor(COLORS.blueText)
    .setRanges([statusRange]).build());

  // Result rules
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Successful')
    .setBackground(COLORS.greenLight).setFontColor(COLORS.greenText)
    .setRanges([resultRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Unsuccessful')
    .setBackground(COLORS.redLight).setFontColor(COLORS.redText)
    .setRanges([resultRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Pending')
    .setBackground(COLORS.amberLight).setFontColor(COLORS.amberText)
    .setRanges([resultRange]).build());

  // Follow-up Days rules (active rows only)
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND(AC2<>"",AC2<0,COUNTIF(Settings!$L$2:$L$7,Q2)>0)')
    .setBackground(COLORS.redLight).setFontColor(COLORS.redText)
    .setRanges([followUpDaysRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND(AC2=0,AC2<>"",COUNTIF(Settings!$L$2:$L$7,Q2)>0)')
    .setBackground(COLORS.amberLight).setFontColor(COLORS.amberText)
    .setRanges([followUpDaysRange]).build());
  cfRules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND(AC2>0,AC2<>"",COUNTIF(Settings!$L$2:$L$7,Q2)>0)')
    .setBackground(COLORS.blueLight).setFontColor(COLORS.blueText)
    .setRanges([followUpDaysRange]).build());

  appsSheet.setConditionalFormatRules(cfRules);

  // Subtle alternating row banding
  appsSheet.getRange(1, 1, MAX_ROWS, appHeaders.length).applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false);

  // =========================================================================
  // 3. FOLLOW-UP TRACKER TAB
  // =========================================================================
  followUpSheet.getRange('A1:H1').merge()
    .setValue('ACTIVE FOLLOW-UP TRACKER')
    .setBackground(COLORS.navy).setFontColor(COLORS.white)
    .setFontSize(14).setFontWeight('bold').setHorizontalAlignment('left');
  followUpSheet.setRowHeight(1, 36);

  const fuHeaders = [
    'Company Name', 'Job Title', 'Application Date', 'Last Contact Date',
    'Follow-up Date', 'Days Overdue / Remaining', 'Next Action', 'Application Status'
  ];
  followUpSheet.getRange(2, 1, 1, fuHeaders.length)
    .setValues([fuHeaders])
    .setBackground(COLORS.slate).setFontColor(COLORS.white)
    .setFontWeight('bold').setHorizontalAlignment('center');
  followUpSheet.setFrozenRows(2);
  followUpSheet.setHiddenGridlines(true);

  const fuFormula = `=IFERROR(SORT(FILTER({Applications!B2:B1000, Applications!C2:C1000, Applications!O2:O1000, Applications!V2:V1000, Applications!U2:U1000, Applications!AC2:AC1000, Applications!W2:W1000, Applications!Q2:Q1000}, Applications!U2:U1000<>"", Applications!Q2:Q1000<>"Rejected", Applications!Q2:Q1000<>"Withdrawn", Applications!Q2:Q1000<>"Offer", Applications!Q2:Q1000<>"No Response"), 5, TRUE), "No follow-ups currently scheduled")`;
  followUpSheet.getRange('A3').setFormula(fuFormula);

  // Formats
  followUpSheet.getRange('C3:E100').setNumberFormat('yyyy-mm-dd');
  followUpSheet.getRange('F3:F100').setNumberFormat('0');
  [180, 200, 130, 130, 130, 165, 165, 140].forEach((w, i) => followUpSheet.setColumnWidth(i + 1, w));

  // Conditional formatting for Follow-Up urgency
  const fuCf = [
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND(F3<>"",ISNUMBER(F3),F3<0)')
      .setBackground(COLORS.redLight).setFontColor(COLORS.redText)
      .setRanges([followUpSheet.getRange('F3:F100')]).build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND(F3<>"",ISNUMBER(F3),F3=0)')
      .setBackground(COLORS.amberLight).setFontColor(COLORS.amberText)
      .setRanges([followUpSheet.getRange('F3:F100')]).build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND(F3<>"",ISNUMBER(F3),F3>0)')
      .setBackground(COLORS.blueLight).setFontColor(COLORS.blueText)
      .setRanges([followUpSheet.getRange('F3:F100')]).build()
  ];
  followUpSheet.setConditionalFormatRules(fuCf);

  // =========================================================================
  // 4. APPLICATION ANALYTICS TAB
  // =========================================================================
  analyticsSheet.setHiddenGridlines(true);
  analyticsSheet.getRange('A1:H1').merge()
    .setValue('APPLICATION ANALYTICS')
    .setBackground(COLORS.navy).setFontColor(COLORS.white)
    .setFontSize(14).setFontWeight('bold');
  analyticsSheet.setRowHeight(1, 36);

  // KPI Summary Table (A3:B16)
  analyticsSheet.getRange('A3:B3').merge().setValue('KEY METRICS').setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  const kpiRows = [
    ['Total Applications Submitted', `=COUNT(Applications!O2:O1000)`],
    ['Applications Submitted This Month', `=COUNTIFS(Applications!O2:O1000, ">="&EOMONTH(TODAY(),-1)+1, Applications!O2:O1000, "<="&EOMONTH(TODAY(),0))`],
    ['Applications Submitted This Week', `=COUNTIFS(Applications!O2:O1000, ">="&(TODAY()-WEEKDAY(TODAY(),2)+1), Applications!O2:O1000, "<="&(TODAY()-WEEKDAY(TODAY(),2)+7))`],
    ['Total Responses Received', `=COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"<>")+COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"",Applications!Q2:Q1000,"Acknowledged")+COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"",Applications!Q2:Q1000,"Screening")+COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"",Applications!Q2:Q1000,"Interview")+COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"",Applications!Q2:Q1000,"Assessment")+COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"",Applications!Q2:Q1000,"Offer")+COUNTIFS(Applications!O2:O1000,"<>",Applications!R2:R1000,"",Applications!Q2:Q1000,"Rejected")`],
    ['Interviews Secured', `=COUNTIFS(Applications!O2:O1000,"<>",Applications!S2:S1000,"<>")+COUNTIFS(Applications!O2:O1000,"<>",Applications!S2:S1000,"",Applications!Q2:Q1000,"Interview")`],
    ['Assessments Received', `=COUNTIFS(Applications!O2:O1000,"<>",Applications!T2:T1000,"<>")+COUNTIFS(Applications!O2:O1000,"<>",Applications!T2:T1000,"",Applications!Q2:Q1000,"Assessment")`],
    ['Job Offers Received', `=COUNTIFS(Applications!O2:O1000,"<>",Applications!Q2:Q1000,"Offer")+COUNTIFS(Applications!O2:O1000,"<>",Applications!Q2:Q1000,"<>Offer",Applications!AA2:AA1000,"Successful")`],
    ['Rejections Received', `=COUNTIFS(Applications!O2:O1000,"<>",Applications!Q2:Q1000,"Rejected")+COUNTIFS(Applications!O2:O1000,"<>",Applications!Q2:Q1000,"<>Rejected",Applications!AA2:AA1000,"Unsuccessful")`],
    ['Applications Still Pending', `=COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"Pending")+COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"",Applications!Q2:Q1000,"Applied")+COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"",Applications!Q2:Q1000,"Acknowledged")+COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"",Applications!Q2:Q1000,"Screening")+COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"",Applications!Q2:Q1000,"Interview")+COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"",Applications!Q2:Q1000,"Assessment")+COUNTIFS(Applications!O2:O1000,"<>",Applications!AA2:AA1000,"",Applications!Q2:Q1000,"On Hold")`],
    ['Applications Requiring Follow-up', `=SUMPRODUCT((Applications!U2:U1000<>"")*(Applications!U2:U1000<=TODAY())*(COUNTIF(Settings!L2:L7,Applications!Q2:Q1000)>0))`],
    ['Response Rate', `=IFERROR(B7/B4, 0)`],
    ['Interview Conversion Rate', `=IFERROR(B8/B4, 0)`],
    ['Offer Conversion Rate', `=IFERROR(B10/B4, 0)`],
    ['Avg Time to First Response (days)', `=IFERROR(AVERAGE(FILTER(Applications!R2:R1000-Applications!O2:O1000, Applications!O2:O1000<>"", Applications!R2:R1000<>"", Applications!R2:R1000>=Applications!O2:O1000)), 0)`],
    ['Avg Time to Interview (days)', `=IFERROR(AVERAGE(FILTER(Applications!S2:S1000-Applications!O2:O1000, Applications!O2:O1000<>"", Applications!S2:S1000<>"", Applications!S2:S1000>=Applications!O2:O1000)), 0)`]
  ];
  analyticsSheet.getRange(4, 1, kpiRows.length, 2).setValues(kpiRows);
  analyticsSheet.getRange('B14:B16').setNumberFormat('0.0%');
  analyticsSheet.getRange('B17:B18').setNumberFormat('0.0');

  // By Job Category (A20:H24)
  analyticsSheet.getRange('A20:H20').setValues([['Job Category', 'Submitted', 'Responses', 'Response Rate', 'Interviews', 'Interview Rate', 'Offers', 'Offer Rate']])
    .setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  const categories = settingsData['Job Category'];
  categories.forEach((cat, i) => {
    const r = 21 + i;
    analyticsSheet.getRange(r, 1, 1, 8).setValues([[
      cat,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!D2:D1000,A${r})`,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!D2:D1000,A${r},Applications!R2:R1000,"<>")`,
      `=IFERROR(C${r}/B${r},0)`,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!D2:D1000,A${r},Applications!S2:S1000,"<>")`,
      `=IFERROR(E${r}/B${r},0)`,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!D2:D1000,A${r},Applications!Q2:Q1000,"Offer")`,
      `=IFERROR(G${r}/B${r},0)`
    ]]);
  });
  analyticsSheet.getRange('D21:D24').setNumberFormat('0.0%');
  analyticsSheet.getRange('F21:F24').setNumberFormat('0.0%');
  analyticsSheet.getRange('H21:H24').setNumberFormat('0.0%');

  // By Source (A27:E35)
  analyticsSheet.getRange('A27:E27').setValues([['Application Source', 'Submitted', 'Responses', 'Interviews', 'Response Rate']])
    .setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  settingsData['Application Source'].forEach((src, i) => {
    const r = 28 + i;
    analyticsSheet.getRange(r, 1, 1, 5).setValues([[
      src,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!G2:G1000,A${r})`,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!G2:G1000,A${r},Applications!R2:R1000,"<>")`,
      `=COUNTIFS(Applications!O2:O1000,"<>",Applications!G2:G1000,A${r},Applications!S2:S1000,"<>")`,
      `=IFERROR(C${r}/B${r},0)`
    ]]);
  });
  analyticsSheet.getRange('E28:E35').setNumberFormat('0.0%');

  // By Employment Type (A38:B43)
  analyticsSheet.getRange('A38:B38').setValues([['Employment Type', 'Submitted']])
    .setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  settingsData['Employment Type'].forEach((emp, i) => {
    const r = 39 + i;
    analyticsSheet.getRange(r, 1, 1, 2).setValues([[emp, `=COUNTIFS(Applications!O2:O1000,"<>",Applications!H2:H1000,A${r})`]]);
  });

  // By Work Arrangement (D38:E41)
  analyticsSheet.getRange('D38:E38').setValues([['Work Arrangement', 'Submitted']])
    .setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  settingsData['Work Arrangement'].forEach((wa, i) => {
    const r = 39 + i;
    analyticsSheet.getRange(r, 4, 1, 2).setValues([[wa, `=COUNTIFS(Applications!O2:O1000,"<>",Applications!I2:I1000,D${r})`]]);
  });

  // By Application Status (D27:E39? Put at G27:H39 so no overlap)
  analyticsSheet.getRange('G27:H27').setValues([['Application Status', 'Count']])
    .setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  settingsData['Application Status'].forEach((st, i) => {
    const r = 28 + i;
    analyticsSheet.getRange(r, 7, 1, 2).setValues([[st, `=COUNTIFS(Applications!O2:O1000,"<>",Applications!Q2:Q1000,G${r})`]]);
  });

  // Rolling 12 Months (D3:G15)
  analyticsSheet.getRange('D3:G3').setValues([['Month', 'Submitted', 'Responses', 'Interviews']])
    .setBackground(COLORS.slate).setFontColor(COLORS.white).setFontWeight('bold');
  for (let m = 0; m < 12; m++) {
    const r = 4 + m;
    const offset = m - 11; // -11 to 0
    analyticsSheet.getRange(r, 4, 1, 4).setValues([[
      `=EOMONTH(TODAY(),${offset-1})+1`,
      `=COUNTIFS(Applications!O2:O1000,">="&D${r},Applications!O2:O1000,"<="&EOMONTH(D${r},0))`,
      `=COUNTIFS(Applications!R2:R1000,">="&D${r},Applications!R2:R1000,"<="&EOMONTH(D${r},0))`,
      `=COUNTIFS(Applications!S2:S1000,">="&D${r},Applications!S2:S1000,"<="&EOMONTH(D${r},0))`
    ]]);
  }
  analyticsSheet.getRange('D4:D15').setNumberFormat('mmm yyyy');
  [210, 105, 95, 115, 105, 110, 145, 95].forEach((w, i) => analyticsSheet.setColumnWidth(i + 1, w));

  // =========================================================================
  // 5. DASHBOARD TAB
  // =========================================================================
  dashboardSheet.setHiddenGridlines(true);
  dashboardSheet.getRange('A1:J1').merge()
    .setValue('FESTUS PHILLIP – JOB APPLICATION TRACKER DASHBOARD')
    .setBackground(COLORS.navy).setFontColor(COLORS.white)
    .setFontSize(16).setFontWeight('bold').setHorizontalAlignment('left');
  dashboardSheet.setRowHeight(1, 44);

  // KPI Card builder
  function makeCard(row, col, title, formula, numFmt, bgHex) {
    const rTitle = dashboardSheet.getRange(row, col, 1, 2);
    const rVal = dashboardSheet.getRange(row + 1, col, 1, 2);
    rTitle.merge().setValue(title)
      .setBackground(bgHex || COLORS.grayLight).setFontColor(COLORS.muted)
      .setFontSize(9).setFontWeight('bold').setHorizontalAlignment('center').setVerticalAlignment('bottom');
    rVal.merge().setFormula(formula)
      .setBackground(bgHex || COLORS.grayLight).setFontColor(COLORS.navy)
      .setFontSize(18).setFontWeight('bold').setHorizontalAlignment('center').setVerticalAlignment('middle');
    if (numFmt) rVal.setNumberFormat(numFmt);
    dashboardSheet.getRange(row, col, 2, 2).setBorder(true, true, true, true, false, false, COLORS.grayBorder, SpreadsheetApp.BorderStyle.SOLID);
  }

  dashboardSheet.setRowHeight(2, 12);
  dashboardSheet.setRowHeight(3, 22); dashboardSheet.setRowHeight(4, 38);
  dashboardSheet.setRowHeight(5, 10);
  dashboardSheet.setRowHeight(6, 22); dashboardSheet.setRowHeight(7, 38);
  dashboardSheet.setRowHeight(8, 10);
  dashboardSheet.setRowHeight(9, 22); dashboardSheet.setRowHeight(10, 38);

  // Row 1 KPIs
  makeCard(3, 1, 'TOTAL SUBMITTED', "='Application Analytics'!B4", '0', COLORS.blueLight);
  makeCard(3, 3, 'THIS MONTH', "='Application Analytics'!B5", '0', COLORS.grayLight);
  makeCard(3, 5, 'THIS WEEK', "='Application Analytics'!B6", '0', COLORS.grayLight);
  makeCard(3, 7, 'TOTAL RESPONSES', "='Application Analytics'!B7", '0', COLORS.grayLight);
  makeCard(3, 9, 'INTERVIEWS SECURED', "='Application Analytics'!B8", '0', COLORS.purpleLight);

  // Row 2 KPIs
  makeCard(6, 1, 'ASSESSMENTS', "='Application Analytics'!B9", '0', COLORS.amberLight);
  makeCard(6, 3, 'JOB OFFERS', "='Application Analytics'!B10", '0', COLORS.greenLight);
  makeCard(6, 5, 'REJECTIONS', "='Application Analytics'!B11", '0', COLORS.redLight);
  makeCard(6, 7, 'STILL PENDING', "='Application Analytics'!B12", '0', COLORS.grayLight);
  makeCard(6, 9, 'FOLLOW-UPS DUE', "='Application Analytics'!B13", '0', COLORS.amberLight);

  // Row 3 KPIs
  makeCard(9, 1, 'RESPONSE RATE', "='Application Analytics'!B14", '0.0%', COLORS.blueLight);
  makeCard(9, 3, 'INTERVIEW RATE', "='Application Analytics'!B15", '0.0%', COLORS.purpleLight);
  makeCard(9, 5, 'OFFER RATE', "='Application Analytics'!B16", '0.0%', COLORS.greenLight);
  makeCard(9, 7, 'AVG DAYS TO RESPONSE', "='Application Analytics'!B17", '0.0', COLORS.grayLight);
  makeCard(9, 9, 'AVG DAYS TO INTERVIEW', "='Application Analytics'!B18", '0.0', COLORS.grayLight);

  for (let c = 1; c <= 10; c++) dashboardSheet.setColumnWidth(c, 118);

  // Dashboard Charts
  const chart1 = dashboardSheet.newChart()
    .setChartType(Charts.ChartType.COLUMN)
    .addRange(analyticsSheet.getRange('D3:E15'))
    .setOption('title', 'Applications Submitted Over Time')
    .setOption('legend', { position: 'none' })
    .setOption('colors', [COLORS.blue])
    .setPosition(12, 1, 0, 0).setOption('width', 575).setOption('height', 260)
    .build();
  dashboardSheet.insertChart(chart1);

  const chart2 = dashboardSheet.newChart()
    .setChartType(Charts.ChartType.PIE)
    .addRange(analyticsSheet.getRange('A20:B24'))
    .setOption('title', 'Applications by Job Category')
    .setOption('pieHole', 0.4)
    .setPosition(12, 6, 0, 0).setOption('width', 575).setOption('height', 260)
    .build();
  dashboardSheet.insertChart(chart2);

  const chart3 = dashboardSheet.newChart()
    .setChartType(Charts.ChartType.BAR)
    .addRange(analyticsSheet.getRange('A38:B43'))
    .setOption('title', 'Applications by Employment Type')
    .setOption('legend', { position: 'none' })
    .setOption('colors', [COLORS.slate])
    .setPosition(26, 1, 0, 0).setOption('width', 575).setOption('height', 260)
    .build();
  dashboardSheet.insertChart(chart3);

  const chart4 = dashboardSheet.newChart()
    .setChartType(Charts.ChartType.COLUMN)
    .addRange(analyticsSheet.getRange('G27:H39'))
    .setOption('title', 'Applications by Application Status')
    .setOption('legend', { position: 'none' })
    .setOption('colors', ['#0EA5E9'])
    .setPosition(26, 6, 0, 0).setOption('width', 575).setOption('height', 260)
    .build();
  dashboardSheet.insertChart(chart4);

  const chart5 = dashboardSheet.newChart()
    .setChartType(Charts.ChartType.LINE)
    .addRange(analyticsSheet.getRange('D3:D15'))
    .addRange(analyticsSheet.getRange('F3:G15'))
    .setOption('title', 'Responses & Interviews Over Time')
    .setOption('colors', ['#10B981', '#8B5CF6'])
    .setPosition(40, 1, 0, 0).setOption('width', 1160).setOption('height', 260)
    .build();
  dashboardSheet.insertChart(chart5);

  ss.setActiveSheet(dashboardSheet);
  SpreadsheetApp.flush();
}