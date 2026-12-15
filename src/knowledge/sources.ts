// Which dataset of the knowledge models each kind of record or logic (B-636): the one map that
// says what a build can know and what it cannot. A kind without a dataset is not modelled by this
// version; a kind whose optional dataset the instance did not serve is not modelled by that build.
// Meant for, and not read yet by: the card's coverage line (B-981), the reference index (B-627) and the list of a table
// card's sources (B-325).

export type SourceKindId =
  | "business_rules"
  | "client_scripts"
  | "ui_actions"
  | "ui_policies"
  | "data_policies"
  | "acls"
  | "notifications"
  | "flows"
  | "form_layout"
  | "hints"
  | "properties";

export interface SourceKind {
  kind: SourceKindId;
  /** The kind's name as a page or a card prints it. */
  label: string;
  /** The platform tables that hold its records. */
  tables: readonly string[];
  /** The datasets (TSV file names, `DatasetSpec.file`) that model it; empty: this version models none of it. */
  datasets: readonly string[];
  /** Its records act on the table they name (logic, security, layout); false for records that only stand for themselves. */
  actsOnTable: boolean;
}

/** Every kind of record or logic the knowledge answers for, modelled or not, in the order a list shows them. */
export const SOURCE_KINDS: readonly SourceKind[] = [
  { kind: "business_rules", label: "business rules", tables: ["sys_script"], datasets: ["business_rules"], actsOnTable: true },
  { kind: "client_scripts", label: "client scripts", tables: ["sys_script_client"], datasets: ["client_scripts"], actsOnTable: true },
  { kind: "ui_actions", label: "UI actions", tables: ["sys_ui_action"], datasets: ["ui_actions"], actsOnTable: true },
  {
    kind: "ui_policies",
    label: "UI policies and their actions",
    tables: ["sys_ui_policy", "sys_ui_policy_action"],
    datasets: ["ui_policies", "ui_policy_actions"],
    actsOnTable: true,
  },
  {
    kind: "data_policies",
    label: "data policies",
    tables: ["sys_data_policy2", "sys_data_policy_rule"],
    datasets: ["data_policies", "data_policy_rules"],
    actsOnTable: true,
  },
  { kind: "acls", label: "ACLs", tables: ["sys_security_acl"], datasets: ["acls"], actsOnTable: true },
  { kind: "notifications", label: "notifications", tables: ["sysevent_email_action"], datasets: [], actsOnTable: true },
  { kind: "flows", label: "flows", tables: ["sys_hub_flow", "sys_hub_trigger_instance"], datasets: ["flows", "flow_triggers"], actsOnTable: true },
  { kind: "form_layout", label: "form layout", tables: ["sys_ui_section", "sys_ui_element"], datasets: [], actsOnTable: true },
  { kind: "hints", label: "hints", tables: ["sys_documentation"], datasets: [], actsOnTable: false },
  { kind: "properties", label: "properties", tables: ["sys_properties"], datasets: [], actsOnTable: false },
];
