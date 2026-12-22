package dev.arbiter.disputes.api;

import dev.arbiter.disputes.domain.Actor;
import dev.arbiter.disputes.domain.Role;
import dev.arbiter.disputes.service.ApiException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.MethodParameter;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * This service sits behind the gateway, which authenticates end users. The gateway proves itself with a shared
 * service token (compared in constant time) and forwards the user as X-Actor-* headers. In Kubernetes a
 * NetworkPolicy also admits only gateway pods.
 */
@Configuration
public class ActorConfig implements WebMvcConfigurer {

    private final byte[] serviceToken;

    public ActorConfig(@Value("${arbiter.service-token}") String serviceToken) {
        if (serviceToken == null || serviceToken.length() < 16) {
            throw new IllegalStateException("arbiter.service-token must be at least 16 characters");
        }
        this.serviceToken = serviceToken.getBytes(StandardCharsets.UTF_8);
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new HandlerInterceptor() {
            @Override
            public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object handler) {
                String given = req.getHeader("X-Service-Token");
                if (given == null || !MessageDigest.isEqual(serviceToken, given.getBytes(StandardCharsets.UTF_8))) {
                    throw new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Missing or invalid service token");
                }
                return true;
            }
        }).addPathPatterns("/v1/**");
    }

    @Override
    public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
        resolvers.add(new HandlerMethodArgumentResolver() {
            @Override
            public boolean supportsParameter(MethodParameter parameter) {
                return parameter.getParameterType() == Actor.class;
            }

            @Override
            public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mav,
                                          NativeWebRequest web, WebDataBinderFactory binders) {
                String id = web.getHeader("X-Actor-Id");
                String roleName = web.getHeader("X-Actor-Role");
                if (id == null || id.isBlank() || roleName == null) {
                    throw new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Missing actor");
                }
                Role role;
                try {
                    role = Role.valueOf(roleName);
                } catch (IllegalArgumentException e) {
                    throw new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Unknown role");
                }
                String merchant = web.getHeader("X-Actor-Merchant");
                if (role == Role.MERCHANT && (merchant == null || merchant.isBlank())) {
                    throw new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Merchant actor without merchant");
                }
                return new Actor(id, role, merchant);
            }
        });
    }
}
