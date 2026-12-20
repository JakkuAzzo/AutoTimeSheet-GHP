const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync('analytics.js','utf8');
function load(path) {
  const inserted=[];
  const document={scripts:[],createElement:()=>({dataset:{}}),head:{appendChild:s=>inserted.push(s)}};
  const window={location:{pathname:path,href:'https://gmt-services.co.uk'+path},GMT_APP_CONFIG:{umami:{enabled:true,websiteId:'fixture',scriptUrl:'https://cloud.umami.is/script.js'}}};
  vm.runInNewContext(source,{window,document,URL});return inserted;
}
for (const path of ['/portal/','/tasks/','/timesheets/','/portal/account.html']) assert.equal(load(path).length,0,`no third party on ${path}`);
for (const path of ['/','/services/','/process/','/reviews/']) {const scripts=load(path);assert.equal(scripts.length,1);assert.equal(scripts[0].dataset.excludeSearch,'true');assert.equal(scripts[0].dataset.excludeHash,'true');assert.equal(scripts[0].referrerPolicy,'no-referrer');}
console.log('Analytics restricted to public routes with query and fragment exclusion: PASS');
