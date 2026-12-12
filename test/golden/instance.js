var p = function (n) { return String(gs.getProperty(n, '') || ''); };
return {
  instanceName: p('instance_name'),
  build: p('glide.buildtag'),
  war: p('glide.war'),
  timeZone: p('glide.sys.default.tz'),
  dateFormat: p('glide.sys.date_format'),
  timeFormat: p('glide.sys.time_format'),
  discoveredBy: gs.getUserName()
};
