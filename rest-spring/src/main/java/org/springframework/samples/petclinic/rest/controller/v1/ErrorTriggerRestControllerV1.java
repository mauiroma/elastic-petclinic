package org.springframework.samples.petclinic.rest.controller.v1;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@CrossOrigin(exposedHeaders = "errors, content-type")
@RequestMapping("/api")
public class ErrorTriggerRestControllerV1 {

    private static final Logger log = LoggerFactory.getLogger(ErrorTriggerRestControllerV1.class);

    @GetMapping("/trigger-error")
    public ResponseEntity<Void> triggerError() {
        log.warn("Error endpoint called — intentionally throwing an exception");
        throw new RuntimeException("Intentional error triggered from the UI for observability testing");
    }
}
