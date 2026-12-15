// Read a deployment payload an integration left in a property: its fields hold the words
// UpdateSet, Upgrade and Commit, read as data and never used as classes (B-259 review round 3).
var text = gs.getProperty('x_acme.deploy.payload', '{}');
var payload = JSON.parse(text);
var push = payload.push || { Commit: { Id: '' }, Commits: [] };
function label(c) {
  return c.Commit + '';
}
var Report = Class.create();
Report.prototype = {
  initialize: function (target) {
    this.UpgradeMode = target ? 'targeted' : 'all';
  },
  mode: function () {
    return this.UpgradeMode;
  },
};
var ids = [];
push.Commits.forEach(function (commit) {
  ids.push(String(commit.id));
});
var report = new Report(A4S.params.UpgradeTarget);
return {
  commitId: JSON.parse(text).CommitId,
  updateSet: payload.UpdateSetId,
  head: push.Commit.Id,
  count: push.Commits.length,
  ids: ids,
  label: label(push),
  mode: report.mode(),
};
