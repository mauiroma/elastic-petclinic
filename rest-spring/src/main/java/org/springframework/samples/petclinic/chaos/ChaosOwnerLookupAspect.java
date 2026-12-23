package org.springframework.samples.petclinic.chaos;

import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.springframework.samples.petclinic.model.Owner;
import org.springframework.samples.petclinic.service.ClinicService;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;

/**
 * Chaos flag rest.n-plus-one: on the owners list and the owner detail endpoints, after the real work, performs `param`
 * extra SEQUENTIAL lookups through the service layer (each one is its own transaction, so Hibernate really runs the SQL
 * and the trace shows a long series of DB spans). The results are discarded.
 */
@Aspect
@Component
public class ChaosOwnerLookupAspect {

    private static final String KEY = "rest.n-plus-one";

    private final ChaosFlags flags;
    private final ClinicService clinicService;

    public ChaosOwnerLookupAspect(ChaosFlags flags, ClinicService clinicService) {
        this.flags = flags;
        this.clinicService = clinicService;
    }

    @Around("execution(* org.springframework.samples.petclinic.rest.controller..OwnerRestController*.listOwners*(..))"
            + " || execution(* org.springframework.samples.petclinic.rest.controller..OwnerRestController*.getOwner(..))")
    public Object extraLookups(ProceedingJoinPoint pjp) throws Throwable {
        Object result = pjp.proceed();
        if (flags.enabled(KEY)) {
            try {
                int count = (int) flags.param(KEY, 25);
                flags.warn(KEY, "running " + count + " extra owner lookups");
                Collection<Owner> all = clinicService.findAllOwners();
                List<Integer> ids = new ArrayList<>();
                for (Owner o : all) {
                    if (o.getId() != null) {
                        ids.add(o.getId());
                    }
                }
                for (int i = 0; i < count && !ids.isEmpty(); i++) {
                    clinicService.findOwnerById(ids.get(i % ids.size()));
                }
            } catch (RuntimeException e) {
                // chaos must never break the request it decorates
                flags.warn(KEY, "extra lookups failed: " + e);
            }
        }
        return result;
    }
}
