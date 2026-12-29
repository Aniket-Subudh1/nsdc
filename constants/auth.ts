export const AUTH_CONTENT = {
    admin:{
        heading:"Welcome back, Admin!",
        subHeading:"Type your email and password. Then type the code we send to your email.",
        SubmitButtonText:"Login as Admin",
        PlaceholderMail:"admin@example.com",
        portal:"admin",
        ForgotPasswordUrl:"/admin/forgot-password",
        RedirectUrl:"/training-partner/login",
        SecondaryButtonText:"Login as Training Center"
    },
    trainingPartner:{
        heading:"Welcome back, Training Center!",
        subHeading:"Log in to work with your learners and batches",
        SubmitButtonText:"Login as Training Center",
        PlaceholderMail:"center@example.com",
        portal:"training_partner",
        ForgotPasswordUrl:"/training-partner/forgot-password",
        RedirectUrl:"/admin/login",
        SecondaryButtonText:"Login as Admin"
    },
} as const;