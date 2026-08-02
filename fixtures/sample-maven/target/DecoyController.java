package decoy;

import org.springframework.web.bind.annotation.RestControllerAdvice;

// Decoy — simulates a compiled/copied .java file landing in target/. If the
// **/target/** exclude isn't actually applied, this would suppress the
// missing-exception-handler-java finding (it has @RestControllerAdvice).
// It must NOT be picked up.
@RestControllerAdvice
public class DecoyController {
}
