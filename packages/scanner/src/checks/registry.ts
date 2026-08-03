import type { Check } from "@readiness/core";
import { missingHeadersCheck } from "./security/missingHeaders.js";
import { exposedSecretsCheck } from "./security/exposedSecrets.js";
import { corsMisconfigCheck } from "./security/corsMisconfig.js";
import { dependencyCvesCheck } from "./security/dependencyCves.js";
import { missingRlsCheck } from "./security/missingRls.js";
import { missingRateLimitCheck } from "./security/missingRateLimit.js";
import { missingCsrfProtectionCheck } from "./security/missingCsrfProtection.js";
import { errorBoundaryCheck } from "./reliability/errorBoundary.js";
import { externalCallTimeoutsCheck } from "./reliability/externalCallTimeouts.js";
import { missingExceptionHandlerJavaCheck } from "./reliability/missingExceptionHandlerJava.js";
import { ciPipelineCheck } from "./reliability/ciPipeline.js";
import { nPlusOneQueriesCheck } from "./reliability/nPlusOneQueries.js";
import { errorMonitoringCheck } from "./observability/errorMonitoring.js";
import { brokenLinksCheck } from "./functional/brokenLinks.js";
import { formValidationCheck } from "./functional/formValidation.js";
import { missingTestCoverageCheck } from "./functional/missingTestCoverage.js";
import { axeViolationsCheck } from "./accessibility/axeViolations.js";
import { coverageReportAnalysisCheck } from "./functional/coverageReportAnalysis.js";

export const CHECK_REGISTRY: Check[] = [
  missingHeadersCheck,
  exposedSecretsCheck,
  corsMisconfigCheck,
  dependencyCvesCheck,
  missingRlsCheck,
  missingRateLimitCheck,
  missingCsrfProtectionCheck,
  errorBoundaryCheck,
  externalCallTimeoutsCheck,
  missingExceptionHandlerJavaCheck,
  ciPipelineCheck,
  nPlusOneQueriesCheck,
  errorMonitoringCheck,
  brokenLinksCheck,
  formValidationCheck,
  missingTestCoverageCheck,
  axeViolationsCheck,
  // Must stay last — needs priorFindings from every other check to correlate against.
  coverageReportAnalysisCheck,
];
