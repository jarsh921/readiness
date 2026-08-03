import type { Check } from "@readiness/core";
import { missingHeadersCheck } from "./security/missingHeaders.js";
import { exposedSecretsCheck } from "./security/exposedSecrets.js";
import { corsMisconfigCheck } from "./security/corsMisconfig.js";
import { dependencyCvesCheck } from "./security/dependencyCves.js";
import { missingRlsCheck } from "./security/missingRls.js";
import { errorBoundaryCheck } from "./reliability/errorBoundary.js";
import { externalCallTimeoutsCheck } from "./reliability/externalCallTimeouts.js";
import { missingExceptionHandlerJavaCheck } from "./reliability/missingExceptionHandlerJava.js";
import { errorMonitoringCheck } from "./observability/errorMonitoring.js";
import { brokenLinksCheck } from "./functional/brokenLinks.js";
import { formValidationCheck } from "./functional/formValidation.js";
import { missingTestCoverageCheck } from "./functional/missingTestCoverage.js";

export const CHECK_REGISTRY: Check[] = [
  missingHeadersCheck,
  exposedSecretsCheck,
  corsMisconfigCheck,
  dependencyCvesCheck,
  missingRlsCheck,
  errorBoundaryCheck,
  externalCallTimeoutsCheck,
  missingExceptionHandlerJavaCheck,
  errorMonitoringCheck,
  brokenLinksCheck,
  formValidationCheck,
  missingTestCoverageCheck,
];
