global interface Batchable<T> {
	void execute(Database.BatchableContext param0, List<T> param1);
	void finish(Database.BatchableContext param0);
	System.Iterable<T> start(Database.BatchableContext param0);

}