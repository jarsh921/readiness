import type { Check } from "@readiness/core";
import { missingHeadersCheck } from "./security/missingHeaders.js";
import { missingHttpsRedirectCheck } from "./security/missingHttpsRedirect.js";
import { exposedSecretsCheck } from "./security/exposedSecrets.js";
import { corsMisconfigCheck } from "./security/corsMisconfig.js";
import { dependencyCvesCheck } from "./security/dependencyCves.js";
import { missingRlsCheck } from "./security/missingRls.js";
import { missingRateLimitCheck } from "./security/missingRateLimit.js";
import { missingCsrfProtectionCheck } from "./security/missingCsrfProtection.js";
import { emailDnsSecurityCheck } from "./security/emailDnsSecurity.js";
import { dnssecCheck } from "./security/dnssec.js";
import { tlsCertExpiryCheck } from "./security/tlsCertExpiry.js";
import { insecureCookiesCheck } from "./security/insecureCookies.js";
import { androidManifestMisconfigCheck } from "./security/androidManifestMisconfig.js";
import { androidHardcodedSecretsCheck } from "./security/androidHardcodedSecrets.js";
import { androidInsecureStorageCheck } from "./security/androidInsecureStorage.js";
import { iosInsecureStorageCheck } from "./security/iosInsecureStorage.js";
import { errorBoundaryCheck } from "./reliability/errorBoundary.js";
import { externalCallTimeoutsCheck } from "./reliability/externalCallTimeouts.js";
import { missingExceptionHandlerJavaCheck } from "./reliability/missingExceptionHandlerJava.js";
import { ciPipelineCheck } from "./reliability/ciPipeline.js";
import { nPlusOneQueriesCheck } from "./reliability/nPlusOneQueries.js";
import { inMemorySessionStoreCheck } from "./reliability/inMemorySessionStore.js";
import { missingProcessCrashHandlerCheck } from "./reliability/missingProcessCrashHandler.js";
import { errorMonitoringCheck } from "./observability/errorMonitoring.js";
import { brokenLinksCheck } from "./functional/brokenLinks.js";
import { formValidationCheck } from "./functional/formValidation.js";
import { missingTestCoverageCheck } from "./functional/missingTestCoverage.js";
import { discoveryFilesCheck } from "./functional/discoveryFiles.js";
import { missingCompressionCheck } from "./functional/missingCompression.js";
import { genericErrorPageCheck } from "./functional/genericErrorPage.js";
import { consoleErrorsCheck } from "./functional/consoleErrors.js";
import { axeViolationsCheck } from "./accessibility/axeViolations.js";
import { coverageReportAnalysisCheck } from "./functional/coverageReportAnalysis.js";

export const CHECK_REGISTRY: Check[] = [
  missingHeadersCheck,
  missingHttpsRedirectCheck,
  exposedSecretsCheck,
  corsMisconfigCheck,
  dependencyCvesCheck,
  missingRlsCheck,
  missingRateLimitCheck,
  missingCsrfProtectionCheck,
  emailDnsSecurityCheck,
  dnssecCheck,
  tlsCertExpiryCheck,
  insecureCookiesCheck,
  androidManifestMisconfigCheck,
  androidHardcodedSecretsCheck,
  androidInsecureStorageCheck,
  iosInsecureStorageCheck,
  errorBoundaryCheck,
  externalCallTimeoutsCheck,
  missingExceptionHandlerJavaCheck,
  ciPipelineCheck,
  nPlusOneQueriesCheck,
  inMemorySessionStoreCheck,
  missingProcessCrashHandlerCheck,
  errorMonitoringCheck,
  brokenLinksCheck,
  formValidationCheck,
  missingTestCoverageCheck,
  discoveryFilesCheck,
  missingCompressionCheck,
  genericErrorPageCheck,
  consoleErrorsCheck,
  axeViolationsCheck,
  // Must stay last — needs priorFindings from every other check to correlate against.
  coverageReportAnalysisCheck,
];
