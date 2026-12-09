// Patch: Site.ExternalUserCreateException (thrown by Site.createExternalUser) has no stub.
global class ExternalUserCreateException extends Exception {
	global List<String> getDisplayMessages() { }

}