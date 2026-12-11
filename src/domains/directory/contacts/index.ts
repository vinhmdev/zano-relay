/** directory/contacts: every Zalo user the account knows. Owns table `users`. */
export type { Contact } from "./models/contact_model.ts";
export { ContactMapper } from "./adapters/contact_mapper.ts";
export { ContactRepository } from "./adapters/contact_repository.ts";
export { ResolveContactUseCase } from "./usecases/resolve_contact_usecase.ts";
export { ContactToolHandler, describeContact } from "./interface/contact_tool_handler.ts";

export const CONTACTS_OWNED_TABLES = ["users"] as const;
