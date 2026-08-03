package com.example.modulea;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

// Deliberately no global exception-handler annotation anywhere in this
// fixture — proves the missing-exception-handler-java check's flag path.
@RestController
public class SomeController {

    @GetMapping("/hello")
    public String hello() {
        return "hello";
    }

    // Seeded issue: mutating endpoint with no rate-limiting library or
    // identifier anywhere in this file — should trip security.missing-rate-limit.
    @PostMapping("/submit")
    public String submit() {
        return "ok";
    }
}
