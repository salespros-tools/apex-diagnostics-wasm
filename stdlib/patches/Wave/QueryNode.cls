// Patch: the jar stub is empty. Members from the CRM Analytics SDK guide (chained SAQL builder).
global class QueryNode {
	global String build(String streamName) { }
	global Wave.QueryNode cap(Integer cap) { }
	global ConnectApi.LiteralJson execute(String streamName) { }
	global Wave.QueryNode filter(String filterCondition) { }
	global Wave.QueryNode filter(List<String> filterConditions) { }
	global Wave.QueryNode foreach(List<Wave.ProjectionNode> projections) { }
	global Wave.QueryNode group() { }
	global Wave.QueryNode group(List<String> groups) { }
	global Wave.QueryNode order(List<List<String>> orders) { }

}
