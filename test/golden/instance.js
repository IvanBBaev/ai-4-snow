var p = function (n) { return String(gs.getProperty(n, '') || ''); };
var prodText = p('glide.installation.production').replace(/^\s+|\s+$/g, '').toLowerCase();
var production = prodText === 'true' ? 'true' : prodText === 'false' ? 'false' : 'unknown';
var dictCount = -1, dictUpdated = '';
try {
  var ga = new GlideAggregate('sys_dictionary');
  ga.addAggregate('COUNT');
  ga.addAggregate('MAX', 'sys_updated_on');
  ga.setGroup(false);
  ga.query();
  if (ga.next()) {
    dictCount = parseInt(ga.getAggregate('COUNT'), 10);
    dictUpdated = String(ga.getAggregate('MAX', 'sys_updated_on') || '');
  }
} catch (e) { dictCount = -1; dictUpdated = ''; }
if (isNaN(dictCount)) dictCount = -1;
var ds = null, domain = '';
try {
  var plugins = typeof pm !== 'undefined' && pm ? pm : new GlidePluginManager();
  ds = String(plugins.isActive('com.glide.domain.msp_extensions')) === 'true' || String(plugins.isActive('com.glide.domain')) === 'true';
} catch (e) { ds = null; }
if (ds) { try { domain = String(gs.getSession().getCurrentDomainID() || ''); } catch (e) { domain = ''; } }
var clock = '';
try { clock = String(new GlideDateTime().getValue() || ''); } catch (e) { clock = ''; }
return {
  production: production,
  instanceName: p('instance_name'),
  instanceId: p('instance_id'),
  build: p('glide.buildtag'),
  war: p('glide.war'),
  timeZone: p('glide.sys.default.tz'),
  dateFormat: p('glide.sys.date_format'),
  timeFormat: p('glide.sys.time_format'),
  dictCount: dictCount,
  dictUpdated: dictUpdated,
  domainSeparated: ds,
  sessionDomain: domain,
  clock: clock
};
// ai-4-snow <version> discover <id> info
