import { makeSecretProviderDefinitionRegistry } from "@linecamp/secret-provider-core/shared/definition";
import * as OnePassword from "@linecamp/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
